import { spawn } from 'node:child_process';

const stdinLineStates = new WeakMap();

export function defaultIo() {
  return {
    cwd: process.cwd(),
    env: process.env,
    stdin: process.stdin,
    stdout: process.stdout,
    stderr: process.stderr,
    fetch: globalThis.fetch,
    signal: undefined,
    spawn
  };
}

export function writeLine(stream, line) {
  try {
    stream.write(`${line}\n`);
  } catch (error) {
    if (error?.code === 'EPIPE' || error?.errno === 'EPIPE') {
      return;
    }
    throw error;
  }
}

function getOrCreateAsyncState(stdin) {
  let state = stdinLineStates.get(stdin);
  if (!state) {
    const iterator = typeof stdin.iterator === 'function'
      ? stdin.iterator({ destroyOnReturn: false })
      : stdin[Symbol.asyncIterator]();
    state = {
      iterator,
      buffer: '',
      done: false
    };
    stdinLineStates.set(stdin, state);
  }
  return state;
}

export async function readLineFromStdin(stdin) {
  if (!stdin) return '';
  if (typeof stdin[Symbol.asyncIterator] === 'function') {
    const state = getOrCreateAsyncState(stdin);
    while (true) {
      const nl = state.buffer.indexOf('\n');
      if (nl !== -1) {
        const line = state.buffer.slice(0, nl);
        state.buffer = state.buffer.slice(nl + 1);
        return line.replace(/\r$/, '');
      }
      if (state.done) {
        const remaining = state.buffer;
        state.buffer = '';
        return remaining.replace(/\r$/, '');
      }
      const { value, done } = await state.iterator.next();
      if (done) {
        state.done = true;
        const remaining = state.buffer;
        state.buffer = '';
        return remaining.replace(/\r$/, '');
      }
      state.buffer += typeof value === 'string' ? value : value?.toString?.('utf8') ?? String(value ?? '');
    }
  }
  return await new Promise((resolve) => {
    let buffer = '';
    const onData = (chunk) => {
      buffer += String(chunk);
      const nl = buffer.indexOf('\n');
      if (nl !== -1) {
        cleanup();
        resolve(buffer.slice(0, nl).trim());
      }
    };
    const onEnd = () => {
      cleanup();
      resolve(buffer.trim());
    };
    function cleanup() {
      stdin?.off?.('data', onData);
      stdin?.off?.('end', onEnd);
    }
    if (typeof stdin.on === 'function') {
      stdin.on('data', onData);
      stdin.on('end', onEnd);
    } else {
      resolve('');
    }
  });
}
