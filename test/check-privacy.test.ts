import { describe, expect, it } from 'vitest';
import { checkPrivacy, scanText } from '../scripts/check-privacy.ts';

// Every sensitive value is assembled at runtime so that this file itself contains no
// literal address, hostname, path, e-mail or token.
const glue = (...parts: string[]) => parts.join('');
const ipv4 = (a: number, b: number, c: number, d: number) => [a, b, c, d].join('.');
const rules = (text: string, path = 'fixture.txt') => scanText(text, path).map((f) => f.rule);

const PUBLIC_IP = ipv4(203, 0, 114, 7);
const SHARED_IP = ipv4(100, 64, 0, 1);
const TAILNET_HOST = glue('box', '.', 'ts', '.', 'net');
const DDNS_HOST = glue('box', '.duck', 'dns.org');
const HOME_PATH = ['', 'home', 'someone', 'app'].join('/');
const CONTAINER_HOME = ['', 'home', 'node', 'app'].join('/');
const WORKSPACE_PATH = ['', 'workspace', 'repo'].join('/');
const EMAIL = glue('someone', '@', 'contoso', '.', 'org');
const NOREPLY_EMAIL = glue('someone', '@', 'users.noreply.github.com');

describe('check-privacy: IPv4 literals', () => {
  it('flags public addresses, including the shared address space', () => {
    expect(rules(`listen ${PUBLIC_IP}:443`)).toEqual(['public-ipv4']);
    expect(rules(`peer=${SHARED_IP}`)).toEqual(['public-ipv4']);
    expect(rules(ipv4(172, 32, 0, 1))).toEqual(['public-ipv4']);
  });

  it('ignores loopback, private, link-local and documentation ranges', () => {
    const allowed = [
      ipv4(127, 0, 0, 1),
      ipv4(0, 0, 0, 0),
      ipv4(10, 1, 2, 3),
      ipv4(172, 16, 0, 1),
      ipv4(172, 31, 255, 254),
      ipv4(192, 168, 1, 1),
      ipv4(169, 254, 0, 1),
      ipv4(192, 0, 2, 1),
      ipv4(198, 51, 100, 1),
      ipv4(203, 0, 113, 1),
    ];
    for (const ip of allowed) expect(rules(ip)).toEqual([]);
  });

  it('ignores invalid octets and longer dotted sequences', () => {
    expect(rules(ipv4(999, 1, 1, 1))).toEqual([]);
    expect(rules(glue(PUBLIC_IP, '.5'))).toEqual([]);
  });
});

describe('check-privacy: hosts and paths', () => {
  it('flags tailnet and dynamic DNS hostnames', () => {
    expect(rules(`https://${TAILNET_HOST}/`)).toEqual(['tailnet-host']);
    expect(rules(`host=${DDNS_HOST}`)).toEqual(['dynamic-dns-host']);
  });

  it('flags home directories, except the container user inside the Dockerfile', () => {
    expect(rules(HOME_PATH)).toEqual(['home-path']);
    expect(rules(CONTAINER_HOME)).toEqual(['home-path']);
    expect(rules(CONTAINER_HOME, 'Dockerfile')).toEqual([]);
    expect(rules(HOME_PATH, 'Dockerfile')).toEqual(['home-path']);
  });

  it('flags workspace paths', () => {
    expect(rules(WORKSPACE_PATH)).toEqual(['workspace-path']);
  });
});

describe('check-privacy: e-mails and credentials', () => {
  it('flags e-mail addresses unless they use the GitHub noreply or an example domain', () => {
    expect(rules(`contact: ${EMAIL}`)).toEqual(['email']);
    expect(rules(glue('someone', '@', 'mail', '.', 'example', '.', 'org'))).toEqual(['email']);
    expect(rules(glue('someone', '@', 'example', '.', 'org'))).toEqual([]);
    expect(rules(NOREPLY_EMAIL)).toEqual([]);
  });

  it('flags private keys and known token prefixes', () => {
    expect(rules(glue('-----BEGIN ', 'RSA ', 'PRIVATE KEY', '-----'))).toEqual(['private-key']);
    expect(rules(glue('token=gh', 'p_', 'A1b2C3d4'.repeat(5)))).toEqual(['github-token']);
    expect(rules(glue('token=github', '_pat_', 'A1b2C3d4'.repeat(6)))).toEqual(['github-fine-grained-token']);
    expect(rules(glue('key=AKI', 'A', 'QWERTYUIOPASDFGH'))).toEqual(['aws-access-key']);
    expect(rules(glue('key=sk-', 'A1b2C3d4'.repeat(5)))).toEqual(['api-key']);
  });
});

describe('check-privacy: allow marker and repository', () => {
  it('skips lines carrying the privacy-ok marker', () => {
    expect(rules(glue(PUBLIC_IP, ' // privacy-ok'))).toEqual([]);
  });

  it('finds nothing in the tracked files', () => {
    const { scanned, findings } = checkPrivacy();
    expect(scanned).toBeGreaterThan(0);
    expect(findings).toEqual([]);
  });
});
