import { describe, expect, it } from 'vitest';
import { inlineParts, parseChatBlocks } from './chatMarkdown';

describe('parseChatBlocks', () => {
  it('reads headings, bullets, and paragraphs the way the assistant writes them', () => {
    const blocks = parseChatBlocks(
      [
        'Two jobs need you this week.',
        '',
        '**Coming up**  ',
        '- **Smith**: install Mon, Dec 21.',
        '- **Lee**: said she is ready next week',
        '  (texted Dec 12).',
        '',
        '### Reach out',
        '1. Call Park',
        '2. Text Reed',
      ].join('\n'),
    );
    expect(blocks).toEqual([
      { kind: 'paragraph', text: 'Two jobs need you this week.' },
      { kind: 'heading', text: 'Coming up' },
      {
        kind: 'list',
        ordered: false,
        items: ['**Smith**: install Mon, Dec 21.', '**Lee**: said she is ready next week (texted Dec 12).'],
      },
      { kind: 'heading', text: 'Reach out' },
      { kind: 'list', ordered: true, items: ['Call Park', 'Text Reed'] },
    ]);
  });

  it('keeps plain lines together as one paragraph', () => {
    expect(parseChatBlocks('First line\nSecond line')).toEqual([
      { kind: 'paragraph', text: 'First line\nSecond line' },
    ]);
  });
});

describe('inlineParts', () => {
  it('splits bold runs out of a line', () => {
    expect(inlineParts('**Smith**: waiting on flooring')).toEqual([
      { text: 'Smith', bold: true },
      { text: ': waiting on flooring', bold: false },
    ]);
    expect(inlineParts('no bold here')).toEqual([{ text: 'no bold here', bold: false }]);
  });
});
