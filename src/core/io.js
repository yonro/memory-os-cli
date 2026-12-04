import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { UsageError } from './errors.js';

const MAX_STDIN_LINE_BYTES = 64 * 1024;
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

function getOrCreateLineState(stdin) {
  let state = stdinLineStates.get(stdin);
  if (!state) {
    state = {
      buffer: '',
      ended: false,
      decoder: new StringDecoder('utf8'),
      iterator: null
    };
    stdinLineStates.set(stdin, state);
  }
  return state;
}

export async function readLineFromStdin(stdin) {
  if (!stdin) return '';
  const state = getOrCreateLineState(stdin);

  const consumeBufferedLine = () => {
    const nl = state.buffer.indexOf('\n');
    if (nl !== -1) {
      const line = state.buffer.slice(0, nl);
      state.buffer = state.buffer.slice(nl + 1);
      return line.replace(/\r$/, '');
    }
    if (state.ended) {
      const remaining = state.buffer;
      state.buffer = '';
      return remaining.replace(/\r$/, '');
    }
    return null;
  };

  const immediate = consumeBufferedLine();
  if (immediate !== null) return immediate;

  if (typeof stdin.on === 'function') {
    return await new Promise((resolve, reject) => {
      const cleanup = () => {
        const off = stdin.off ?? stdin.removeListener;
        if (typeof off === 'function') {
          off.call(stdin, 'data', onData);
          off.call(stdin, 'end', onEnd);
          off.call(stdin, 'close', onEnd);
          off.call(stdin, 'error', onError);
        }
        stdin.pause?.();
        if (stdin === process.stdin) {
          stdin.unref?.();
        }
      };

      const onData = (chunk) => {
        state.buffer += typeof chunk === 'string' ? chunk : state.decoder.write(chunk);
        if (Buffer.byteLength(state.buffer, 'utf8') > MAX_STDIN_LINE_BYTES && !state.buffer.includes('\n')) {
          cleanup();
          reject(new UsageError('Interactive input line exceeds maximum length (64 KiB).'));
          return;
        }
        const line = consumeBufferedLine();
        if (line !== null) {
          cleanup();
          resolve(line);
        }
      };

      const onEnd = () => {
        state.buffer += state.decoder.end();
        state.ended = true;
        cleanup();
        resolve(consumeBufferedLine() ?? '');
      };

      const onError = (err) => {
        cleanup();
        reject(err);
      };

      stdin.on('data', onData);
      stdin.on('end', onEnd);
      stdin.on('close', onEnd);
      stdin.on('error', onError);
      if (stdin === process.stdin) {
        stdin.ref?.();
      }
      stdin.resume?.();
    });
  }

  if (typeof stdin[Symbol.asyncIterator] === 'function') {
    if (!state.iterator) {
      state.iterator = stdin[Symbol.asyncIterator]();
    }
    while (true) {
      const line = consumeBufferedLine();
      if (line !== null) return line;
      const { value, done } = await state.iterator.next();
      if (done) {
        state.ended = true;
        await state.iterator.return?.().catch?.(() => {});
        return consumeBufferedLine() ?? '';
      }
      state.buffer += typeof value === 'string' ? value : value?.toString?.('utf8') ?? String(value ?? '');
      if (Buffer.byteLength(state.buffer, 'utf8') > MAX_STDIN_LINE_BYTES && !state.buffer.includes('\n')) {
        await state.iterator.return?.().catch?.(() => {});
        throw new UsageError('Interactive input line exceeds maximum length (64 KiB).');
      }
    }
  }

  return '';
}
