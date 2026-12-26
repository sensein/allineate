import { describe, expect, it } from 'vitest';
import type { Thread } from '../../annotate/src/comments.js';
import { talkText } from '../src/modes/annotate-panel.js';
import { inPlace, plainText, timeText, writerText } from '../src/modes/comments-panel.js';

describe('comments in the panel (#462)', () => {
  it('signs that hide or turn text around are shown as "?", and lines and joined signs stay', () => {
    expect(plainText('a\u202eb\u200b\u2066c\u0007')).toBe('a?b??c?');
    expect(plainText('one\n\ttwo')).toBe('one\n\ttwo');
    expect(plainText('\u{1f469}\u200d\u{1f52c} \u0645\u06cc\u200c')).toBe('\u{1f469}\u200d\u{1f52c} \u0645\u06cc\u200c');
  });
  it('the year is said when it is another one', () => {
    const at = new Date(2026, 11, 24, 9, 12).toISOString();
    expect(timeText(at, new Date(2026, 11, 26))).toBe('Dec 24, 09:12');
    expect(timeText(at, new Date(2027, 0, 2))).toBe('Dec 24, 2026, 09:12');
  });
  it('open threads come before the resolved ones, each in their order', () => {
    const t = (id: string, done = false) =>
      ({ head: { id }, replies: [], resolved: done ? { by: 'Ana', at: '' } : null }) as unknown as Thread;
    expect(inPlace([t('a', true), t('b'), t('c', true), t('d')]).map((x) => x.head.id)).toEqual(['b', 'd', 'a', 'c']);
  });
  it('a row says how many, and how many are open', () => {
    expect(talkText({ comments: 1, open: 0 })).toBe('1 comment, all resolved');
    expect(talkText({ comments: 3, open: 2 })).toBe('3 comments, 2 open');
  });
  it('a person who typed "You" as a name is not the reader', () => {
    expect(writerText('Ana', true)).toBe('You');
    expect(writerText('Ana')).toBe('Ana');
    expect(writerText(' you ')).toBe('\u201cyou\u201d (name)');
    expect(writerText('No name')).toBe('\u201cNo name\u201d (name)');
    expect(writerText('anonymous')).toBe('No name');
  });
});
