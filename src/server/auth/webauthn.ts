import {
  type AuthenticationResponseJSON,
  type AuthenticatorTransport,
  generateAuthenticationOptions,
  generateRegistrationOptions,
  type PublicKeyCredentialCreationOptionsJSON,
  type PublicKeyCredentialRequestOptionsJSON,
  type RegistrationResponseJSON,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from '@simplewebauthn/server';
import type { PasskeyRecord, UserRecord } from './store.ts';

export interface WebAuthnConfig {
  rpId: string;
  rpName: string;
  origin: string;
}

export interface VerifiedRegistration {
  id: string;
  publicKey: Uint8Array;
  counter: number;
  transports: string[];
  deviceType: string;
  backedUp: boolean;
}

export interface VerifiedAuthentication {
  credentialId: string;
  newCounter: number;
}

export interface WebAuthnService {
  registrationOptions(
    user: UserRecord,
    existing: readonly PasskeyRecord[],
  ): Promise<PublicKeyCredentialCreationOptionsJSON>;
  verifyRegistration(
    response: RegistrationResponseJSON,
    expectedChallenge: string,
  ): Promise<VerifiedRegistration | null>;
  authenticationOptions(): Promise<PublicKeyCredentialRequestOptionsJSON>;
  verifyAuthentication(
    response: AuthenticationResponseJSON,
    expectedChallenge: string,
    passkey: PasskeyRecord,
  ): Promise<VerifiedAuthentication | null>;
}

const CHALLENGE_TIMEOUT_MS = 60_000;
const SUPPORTED_ALGORITHMS = [-7, -257];

export class SimpleWebAuthnService implements WebAuthnService {
  readonly #config: WebAuthnConfig;

  constructor(config: WebAuthnConfig) {
    this.#config = config;
  }

  registrationOptions(
    user: UserRecord,
    existing: readonly PasskeyRecord[],
  ): Promise<PublicKeyCredentialCreationOptionsJSON> {
    return generateRegistrationOptions({
      rpName: this.#config.rpName,
      rpID: this.#config.rpId,
      userID: Uint8Array.from(Buffer.from(user.id, 'base64url')),
      userName: 'owner',
      userDisplayName: user.displayName,
      timeout: CHALLENGE_TIMEOUT_MS,
      attestationType: 'none',
      supportedAlgorithmIDs: SUPPORTED_ALGORITHMS,
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
      excludeCredentials: existing.map((k) => ({
        id: k.id,
        transports: k.transports as AuthenticatorTransport[],
      })),
    });
  }

  async verifyRegistration(
    response: RegistrationResponseJSON,
    expectedChallenge: string,
  ): Promise<VerifiedRegistration | null> {
    try {
      const v = await verifyRegistrationResponse({
        response,
        expectedChallenge,
        expectedOrigin: this.#config.origin,
        expectedRPID: this.#config.rpId,
        requireUserVerification: true,
      });
      if (!v.verified || !v.registrationInfo) return null;
      const { credential, credentialDeviceType, credentialBackedUp } = v.registrationInfo;
      return {
        id: credential.id,
        publicKey: Uint8Array.from(credential.publicKey),
        counter: credential.counter,
        transports: credential.transports ?? response.response.transports ?? [],
        deviceType: credentialDeviceType,
        backedUp: credentialBackedUp,
      };
    } catch {
      return null;
    }
  }

  authenticationOptions(): Promise<PublicKeyCredentialRequestOptionsJSON> {
    return generateAuthenticationOptions({
      rpID: this.#config.rpId,
      timeout: CHALLENGE_TIMEOUT_MS,
      userVerification: 'required',
      allowCredentials: [],
    });
  }

  async verifyAuthentication(
    response: AuthenticationResponseJSON,
    expectedChallenge: string,
    passkey: PasskeyRecord,
  ): Promise<VerifiedAuthentication | null> {
    try {
      const v = await verifyAuthenticationResponse({
        response,
        expectedChallenge,
        expectedOrigin: this.#config.origin,
        expectedRPID: this.#config.rpId,
        requireUserVerification: true,
        credential: {
          id: passkey.id,
          publicKey: Uint8Array.from(passkey.publicKey),
          counter: passkey.counter,
          transports: passkey.transports as AuthenticatorTransport[],
        },
      });
      if (!v.verified) return null;
      return {
        credentialId: v.authenticationInfo.credentialID,
        newCounter: v.authenticationInfo.newCounter,
      };
    } catch {
      return null;
    }
  }
}
