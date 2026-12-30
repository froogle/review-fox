export function fileSections(diff: string): string[] {
  if (diff === '') return [];
  const sections: string[] = [];
  for (const chunk of diff.split(/(?<=\n)(?=diff --git )/)) {
    const last = sections.at(-1);
    const isSecondHalfOfTypeChange = last !== undefined && firstLine(last) === firstLine(chunk);
    if (isSecondHalfOfTypeChange) sections[sections.length - 1] = last + chunk;
    else sections.push(chunk);
  }
  if (sections[0] !== undefined && !sections[0].startsWith('diff --git '))
    throw new Error('The diff does not start with a file header');
  return sections;
}

function firstLine(s: string): string {
  const end = s.indexOf('\n');
  return end === -1 ? s : s.slice(0, end + 1);
}
