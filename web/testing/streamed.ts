// A streamed NDJSON response the test feeds line by line.
export function streamed() {
  let push!: (line: object) => void;
  let end!: () => void;
  const enc = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      push = (line) => c.enqueue(enc.encode(`${JSON.stringify(line)}\n`));
      end = () => c.close();
    },
  });
  return {
    response: new Response(body, { status: 200 }),
    push: (l: object) => push(l),
    end: () => end(),
  };
}
