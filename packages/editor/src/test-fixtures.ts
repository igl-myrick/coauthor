import type { JSONContent } from '@tiptap/core';

const text = (value: string, marks?: JSONContent['marks']): JSONContent =>
  marks === undefined ? { type: 'text', text: value } : { type: 'text', text: value, marks };

const paragraph = (...content: JSONContent[]): JSONContent => ({ type: 'paragraph', content });

/** A document using every V1 node and mark, and every kind of stored color. Test-only. */
export const EVERY_FEATURE_DOC: JSONContent = {
  type: 'doc',
  content: [
    { type: 'heading', attrs: { level: 1 }, content: [text('Title')] },
    { type: 'heading', attrs: { level: 2 }, content: [text('Section')] },
    { type: 'heading', attrs: { level: 3 }, content: [text('Subsection')] },
    paragraph(
      text('bold', [{ type: 'bold' }]),
      text(' italic', [{ type: 'italic' }]),
      text(' underline', [{ type: 'underline' }]),
      text(' strike', [{ type: 'strike' }]),
      text(' code', [{ type: 'code' }]),
      text(' link', [{ type: 'link', attrs: { href: 'https://a.example' } }]),
      { type: 'hardBreak' },
      text('preset', [{ type: 'textStyle', attrs: { color: 'preset:red' } }]),
      text(' custom', [{ type: 'textStyle', attrs: { color: '#123456' } }]),
      text(' unknown preset', [{ type: 'textStyle', attrs: { color: 'preset:teal' } }]),
      text(' highlight', [{ type: 'highlight' }]),
      text(' colored highlight', [{ type: 'highlight', attrs: { color: 'preset:yellow' } }]),
    ),
    {
      type: 'bulletList',
      content: [{ type: 'listItem', content: [paragraph(text('bullet'))] }],
    },
    {
      type: 'orderedList',
      content: [{ type: 'listItem', content: [paragraph(text('numbered'))] }],
    },
    {
      type: 'taskList',
      content: [
        { type: 'taskItem', attrs: { checked: true }, content: [paragraph(text('done'))] },
        {
          type: 'taskItem',
          attrs: { checked: false },
          content: [
            paragraph(text('nested parent')),
            {
              type: 'taskList',
              content: [
                {
                  type: 'taskItem',
                  attrs: { checked: false },
                  content: [paragraph(text('nested'))],
                },
              ],
            },
          ],
        },
      ],
    },
    { type: 'blockquote', content: [paragraph(text('quote'))] },
    { type: 'codeBlock', content: [text('const x = 1;')] },
    { type: 'horizontalRule' },
    paragraph(text('end')),
  ],
};
