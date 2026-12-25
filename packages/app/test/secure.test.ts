import { describe, expect, it, vi } from 'vitest';
import { httpsAddress, localAddress, needSecureAddress } from '../src/front/secure.js';

const at = (href: string) => httpsAddress(new URL(href) as unknown as Location);

describe('the address with https (issue #405)', () => {
  it('keeps the path, the query and the part after #', () => {
    for (const rest of [
      '/',
      '/allineate/',
      '/allineate/index.html?app=explore',
      '/allineate/pr-12/?app=explore',
      '/allineate/staging/#!%7B%22a%22:1%7D',
      '/allineate/?sub=MITU01&note=a%20b+c#!{"layers":[{"source":"zarr://http://other.example/x"}]}',
    ])
      expect(at(`http://sensein.group${rest}`)).toBe(new URL(`https://sensein.group${rest}`).href);
  });

  it('keeps a long link to the last character', () => {
    const state = { note: 'ü "quoted" 50 % http: ', layers: Array.from({ length: 3000 }, (_, i) => `http://a.example/${i}`) };
    const rest = `/allineate/?app=annotate#!${encodeURIComponent(JSON.stringify(state))}`;
    expect(rest.length).toBeGreaterThan(100_000);
    const to = at(`http://sensein.group${rest}`)!;
    expect(to).toBe(`https://sensein.group${rest}`);
    expect(JSON.parse(decodeURIComponent(new URL(to).hash.slice(2)))).toEqual(state);
  });

  it('is not used on the computer itself, at an address with a port, or with https', () => {
    for (const href of [
      'http://localhost/',
      'http://localhost:8000/?app=explore',
      'http://allineate.localhost/',
      'http://localhost./',
      'http://127.0.0.1/',
      'http://127.0.0.1:8000/',
      'http://[::1]/',
      'http://[::1]:8000/',
      'http://some-computer:8000/allineate/',
      'http://192.168.1.20:8000/',
      'http://sensein.group:8080/allineate/',
      'https://sensein.group/allineate/#!x',
      'https://sensein.group:8443/',
      'file:///site/index.html',
    ])
      expect(at(href), href).toBeNull();
  });

  it('is used for names that only look like the computer itself, and for port 80', () => {
    for (const host of ['localhost.example', 'notlocalhost', '127.0.0.1.example', 'localhost.sensein.group', '128.0.0.1'])
      expect(at(`http://${host}/a`), host).toBe(`https://${host}/a`);
    expect(at('http://sensein.group:80/a')).toBe('https://sensein.group/a');
  });
});

describe('the address on the computer that serves the page', () => {
  it('keeps the port and the whole path, and nothing else', () => {
    for (const [href, local] of [
      ['http://some-computer:8000/', 'http://localhost:8000/'],
      ['http://some-computer:8000/allineate/?app=explore#!x', 'http://localhost:8000/allineate/'],
      // a path that starts with two slashes is not the name of a computer
      ['http://some-computer:8000//', 'http://localhost:8000//'],
      ['http://some-computer:8000//allineate/?a#b', 'http://localhost:8000//allineate/'],
      ['http://name:word@192.168.1.20:8000/a//b/', 'http://localhost:8000/a//b/'],
    ])
      expect(localAddress(href!)).toBe(local);
  });
});

describe('what the page does first', () => {
  const open = (href: string, secure: boolean) => {
    const replace = vi.fn();
    const url = new URL(href);
    const location = { href: url.href, protocol: url.protocol, hostname: url.hostname, port: url.port, pathname: url.pathname, replace };
    const page = { hidden: false };
    const document = { documentElement: page, addEventListener: vi.fn() };
    // a use of the storage fails the test: `localStorage` and the others are not there
    const w = { location, document, crypto: secure ? { subtle: {} } : {} } as unknown as Window;
    return { go: () => needSecureAddress(w), replace, page, document };
  };

  it('goes on where the page works', () => {
    for (const href of ['https://sensein.group/allineate/', 'http://localhost:8000/', 'http://127.0.0.1:8000/']) {
      const { go, replace, page } = open(href, true);
      expect(go).not.toThrow();
      expect([replace.mock.calls.length, page.hidden]).toEqual([0, false]);
    }
  });

  it('goes to https once, without a step in the history, and stops the script', () => {
    const { go, replace, page, document } = open('http://sensein.group/allineate/?app=explore#!x', false);
    expect(go).toThrow('https');
    expect(replace.mock.calls).toEqual([['https://sensein.group/allineate/?app=explore#!x']]);
    expect([page.hidden, document.addEventListener.mock.calls.length]).toEqual([true, 0]);
  });

  it('stops the script and waits with its message for the page where it cannot work', () => {
    for (const href of ['http://some-computer:8000/', 'https://sensein.group/allineate/']) {
      const { go, replace, document } = open(href, false);
      expect(go).toThrow('cannot start');
      expect(replace).not.toHaveBeenCalled();
      expect(document.addEventListener.mock.calls.map((c) => c[0] as string)).toEqual(['DOMContentLoaded']);
    }
  });
});
