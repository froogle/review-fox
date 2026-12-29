#!/usr/bin/env node
import { writeFileSync } from 'node:fs';

const fence = '```';
const finding = (body) => ({
  severity: 'major',
  file: 'feature.ts',
  line: 1,
  title: 'Unchecked input',
  body,
});
const answer = (body) => ({
  summary: 'One problem found.',
  findings: [finding(body)],
  rulesUsed: [],
});
const plain = JSON.stringify(answer('The input is not checked.'));
const fenced = (value) => `Here is my review.\n${fence}json\n${JSON.stringify(value, null, 2)}\n${fence}\n`;

const outputs = {
  json: () => process.stdout.write(`${plain}\n`),
  prose: () => process.stdout.write('I looked at the change and it seems fine.\n'),
  'bad-schema': () => process.stdout.write(`${JSON.stringify({ summary: 'No findings key.', rulesUsed: [] })}\n`),
  fail: () => {
    process.stderr.write('fake tool failed: boom\n');
    process.exit(3);
  },
  'fail-stdout': () => {
    process.stdout.write('fake tool: not logged in\n');
    process.exitCode = 3;
  },
  slow: () => setTimeout(() => process.stdout.write(`${plain}\n`), 60_000),
  noisy: () => {
    for (let i = 0; i < 100_000; i++) process.stdout.write('progress: still working on the review, please wait\n');
    process.stdout.write(fenced(answer('The input is not checked.')));
  },
};

if (process.env.FAKE_TOOL_ENV_FILE) {
  writeFileSync(
    process.env.FAKE_TOOL_ENV_FILE,
    JSON.stringify({
      mark: process.env.REVIEW_FOX_TEST_MARK ?? null,
      onlyInProcess: process.env.REVIEW_FOX_ONLY_IN_PROCESS !== undefined,
    }),
  );
}
if (process.env.FAKE_TOOL_PID_FILE) writeFileSync(process.env.FAKE_TOOL_PID_FILE, String(process.pid));

let stdin = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => (stdin += chunk));
process.stdin.on('end', () => {
  if (process.env.FAKE_TOOL_STDIN_FILE) writeFileSync(process.env.FAKE_TOOL_STDIN_FILE, stdin);
  outputs[process.env.FAKE_TOOL_MODE ?? 'json']();
});
