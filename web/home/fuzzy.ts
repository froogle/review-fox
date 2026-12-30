export function fuzzyMatch(query: string, text: string): boolean {
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  let at = 0;
  for (let i = 0; i < t.length && at < q.length; i++) {
    if (t[i] === q[at]) at++;
  }
  return at === q.length;
}
