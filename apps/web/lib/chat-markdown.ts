import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import remarkStringify from 'remark-stringify';
import { unified } from 'unified';
import type { ChatSource } from './types';

const markdown = unified().use(remarkParse).use(remarkGfm).use(remarkStringify).freeze();

type Node = {
  type: string;
  children?: Node[];
  value?: string;
  url?: string;
  alt?: string | null;
  identifier?: string;
  title?: string | null;
};

export function chatMarkdown(reply: string, sources?: ChatSource[] | null): string {
  if (!sources?.length) return reply;

  const urls = new Map(sources.map(({ id, url }) => [id, url]));
  const tree = markdown.parse(reply);

  function restrictLinks(node: Node) {
    if (!node.children) return;

    node.children = node.children.flatMap((child) => {
      if (child.type === 'link') {
        const label = child.children?.length === 1 ? child.children[0] : undefined;
        const url = label?.type === 'text' ? urls.get(label.value ?? '') : undefined;
        if (url) return [{ ...child, url, title: null }];

        // Inline code keeps even bare URLs and autolinks inert when the Markdown is reopened.
        const value = label?.value ?? child.url ?? '';
        return value ? [{ type: 'inlineCode', value: value.replace(/\s+/g, ' ') }] : [];
      }
      if (
        child.type === 'linkReference' ||
        child.type === 'image' ||
        child.type === 'imageReference'
      ) {
        const value = child.alt ?? child.identifier ?? '';
        return value ? [{ type: 'inlineCode', value: value.replace(/\s+/g, ' ') }] : [];
      }
      if (child.type === 'html') {
        // Keep HTML from becoming active in viewers that support raw HTML.
        return [{ type: 'inlineCode', value: (child.value ?? '').replace(/\s+/g, ' ') }];
      }
      if (
        child.type === 'definition' ||
        child.type === 'footnoteDefinition' ||
        child.type === 'footnoteReference'
      )
        return [];
      restrictLinks(child);
      return [child];
    });
  }

  restrictLinks(tree);
  return markdown.stringify(tree).trimEnd();
}
