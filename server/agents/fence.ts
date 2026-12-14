// The fence around untrusted text in a prompt (text from a pull request, or from an agent that
// read one): everything between the tags is data, and the text can't close the fence early.

export const PR_FENCE = 'untrusted-pr-content';

// Each tag and how to find it in a text, in any capitals.
const TAGS = {
  [PR_FENCE]: /untrusted-pr-content/gi,
  'untrusted-map': /untrusted-map/gi,
  'untrusted-drafts': /untrusted-drafts/gi,
  'base-architecture-map': /base-architecture-map/gi,
};
type Tag = keyof typeof TAGS;

// Text as it goes inside the fence: the tag is renamed wherever it appears.
export const unfenced = (text: string, tag: Tag = PR_FENCE): string =>
  text.replaceAll(TAGS[tag], () => tag.replaceAll('-', '_'));

export const fenced = (text: string, tag: Tag = PR_FENCE): string =>
  `<${tag}>\n${unfenced(text, tag)}\n</${tag}>`;
