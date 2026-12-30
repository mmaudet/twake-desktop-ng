// Addresses of the meetings: the Meet site of a space, its links, its Visio application.
import { describe, expect, it } from 'vitest';
import { spaceHosts } from '../../src/apps/hosts';
import { meetingCode, meetingOf, meetingUrl, meetSite } from '../../src/visio/site';

const SITE = 'https://meet.example.org';

describe('the Meet site of a space', () => {
  it.each([
    ['https://meet.example.org', SITE],
    ['https://meet.example.org/?silentLogin=true', SITE],
    ['https://Meet.Example.org:8443/', 'https://meet.example.org:8443'],
  ])('%s', (flag, site) => expect(meetSite({ 'visio.embedded-app-url': flag })).toBe(site));

  it.each([undefined, null, '', true, 'meet.example.org', 'http://meet.example.org', 'javascript:alert(1)'])('none for the flag %s', flag => {
    expect(meetSite({ 'visio.embedded-app-url': flag })).toBeNull();
  });
});

describe('the code of a meeting', () => {
  it.each(['abc-defg-hij', 'ABC-DEFG-HIJ', 'abcdefghij', ' abc-defg-hij '])('%s', text => expect(meetingCode(text)).toBe('abc-defg-hij'));
  it.each(['', 'abc', 'abc-defg-hijk', 'feedback', 'abc defg hij', 'abc-defg-hij/x'])('not one: « %s »', text => expect(meetingCode(text)).toBeNull());
});

describe('the meeting an address leads to', () => {
  it.each(['/abc-defg-hij', '/abc-defg-hij/', '/ABC-defg-hij?x=1#y'])('%s', p => expect(meetingOf(SITE, SITE + p)).toBe('abc-defg-hij'));
  it.each([
    SITE, `${SITE}/feedback`, `${SITE}/recording/abc-defg-hij`,
    'https://meet.example.org.evil.example/abc-defg-hij', 'https://evil.example/https://meet.example.org/abc-defg-hij',
    'http://meet.example.org/abc-defg-hij', 'https://meet.example.org:8443/abc-defg-hij', 'mailto:abc-defg-hij@meet.example.org', 'abc-defg-hij',
  ])('none: %s', url => expect(meetingOf(SITE, url)).toBeNull());
  it('none in a space without Visio', () => expect(meetingOf(null, `${SITE}/abc-defg-hij`)).toBeNull());
});

it('a meeting opens in the Visio application of the space', () => {
  expect(meetingUrl(spaceHosts('https://alice.example.org'), 'abc-defg-hij')).toBe('https://alice-visio.example.org/#/bridge/abc-defg-hij');
});
