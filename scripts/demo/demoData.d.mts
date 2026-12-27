export function demoEnv(
  root: string,
  port: number,
  parentEnv: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv;
export function makeDemo(root: string, env: NodeJS.ProcessEnv): Promise<void>;
