import fs from 'node:fs/promises';
import path from 'node:path';
import { hasFlag } from '../core/args.js';
import { COMMAND_NAME } from '../core/constants.js';
import { UsageError } from '../core/errors.js';
import { readLineFromStdin, writeLine } from '../core/io.js';
import { userHome } from '../core/runtime.js';
import { credentialsPath } from '../network/auth.js';
import { assertKnownOptions } from '../api/input.js';
import { errorToExitCode } from '../api/errors.js';
import { writeFailure, writeSuccess } from '../api/envelope.js';
import { serviceContext } from '../api/service-context.js';
import { writeHumanServiceHelp, writeServiceHelpSchema } from '../api/contracts/help-schema.js';
import { writeHumanServiceFailure, writeHumanServiceResult } from '../api/service-output.js';
import {
  credentialStatusCommand,
  loginCommand,
  tokenCommand,
  writeLoginHelp,
  writeTokenHelp
} from './auth.js';

const ALLOWED_LOGOUT_FLAGS = new Set(['--yes', '-y', '--json', '--dry-run', '--preview']);

export function writeAccountHelp(io, subcommand) {
  if (subcommand === 'login') {
    writeLoginHelp(io);
    return 0;
  }
  if (subcommand === 'logout') {
    writeLine(io.stdout, 'Account logout command:');
    writeLine(io.stdout, `  ${COMMAND_NAME} account logout [--yes] [--dry-run] [--json]`);
    writeLine(io.stdout, '');
    writeLine(io.stdout, 'Remove locally stored XMemo credentials owned by the CLI.');
    writeLine(io.stdout, 'Client MCP configurations and agent-managed OAuth sessions are not modified.');
    return 0;
  }
  if (subcommand === 'status') {
    writeLine(io.stdout, 'Account status command:');
    writeLine(io.stdout, `  ${COMMAND_NAME} account status [--verify] [--base-url <url>] [--json]`);
    writeLine(io.stdout, '');
    writeLine(io.stdout, 'Check active authentication state.');
    return 0;
  }
  if (subcommand === 'token') {
    writeTokenHelp(io);
    return 0;
  }
  if (subcommand === 'whoami') {
    if (writeHumanServiceHelp(io, 'account.whoami')) return 0;
  }
  if (subcommand === 'usage') {
    if (writeHumanServiceHelp(io, 'account.usage')) return 0;
  }

  writeLine(io.stdout, 'Account commands:');
  writeLine(io.stdout, `  ${COMMAND_NAME} account login [--base-url <url>] [--allow-plaintext] [--json]`);
  writeLine(io.stdout, `  ${COMMAND_NAME} account logout [--yes] [--dry-run] [--json]`);
  writeLine(io.stdout, `  ${COMMAND_NAME} account status [--verify] [--base-url <url>] [--json]`);
  writeLine(io.stdout, `  ${COMMAND_NAME} account whoami [--base-url <url>] [--json]`);
  writeLine(io.stdout, `  ${COMMAND_NAME} account usage [--base-url <url>] [--json]`);
  writeLine(io.stdout, `  ${COMMAND_NAME} account token <status|add|set> [--json]`);
  writeLine(io.stdout, '');
  writeLine(io.stdout, 'Manage XMemo account authentication, stored credentials, and tokens.');
  writeLine(io.stdout, 'Credentials are user-scoped; token values are never printed.');
  return 0;
}

export async function accountLogout(args, io) {
  for (const arg of args) {
    if (arg.startsWith('-')) {
      if (!ALLOWED_LOGOUT_FLAGS.has(arg)) {
        throw new UsageError(`Unsupported account logout option: ${arg}`);
      }
    } else {
      throw new UsageError(`account logout does not accept positional arguments: ${arg}`);
    }
  }

  const yes = hasFlag(args, '--yes') || hasFlag(args, '-y');
  const isJson = hasFlag(args, '--json');
  const dryRun = hasFlag(args, '--dry-run') || hasFlag(args, '--preview');
  const primaryCredPath = credentialsPath(io.env);
  const allowSkillFallback = !io.env?.XMEMO_CONFIG_HOME && !io.env?.MEMORY_OS_CONFIG_HOME;
  const skillFallbackPath = allowSkillFallback ? path.join(userHome(io.env ?? process.env), '.xmemo', 'skill-credentials.json') : null;

  const primaryStat = await fs.stat(primaryCredPath).catch(() => null);
  const primaryExists = Boolean(primaryStat && primaryStat.isFile());
  const fallbackStat = skillFallbackPath ? await fs.stat(skillFallbackPath).catch(() => null) : null;
  const fallbackExists = Boolean(fallbackStat && fallbackStat.isFile());
  const credPath = !primaryExists && fallbackExists ? skillFallbackPath : primaryCredPath;
  const exists = primaryExists || fallbackExists;

  if (dryRun) {
    if (isJson) {
      writeLine(io.stdout, JSON.stringify({
        schemaVersion: '1',
        ok: true,
        command: 'account.logout',
        dryRun: true,
        removed: false,
        wouldRemove: exists,
        path: credPath,
        clientConfigsPreserved: true,
        data: {
          dryRun: true,
          removed: false,
          wouldRemove: exists,
          path: credPath,
          clientConfigsPreserved: true
        },
        error: null
      }, null, 2));
      return 0;
    }
    if (exists) {
      writeLine(io.stdout, `[dry-run] Would remove local credential file: ${credPath}`);
    } else {
      writeLine(io.stdout, `[dry-run] No local XMemo credential file found at ${credPath}.`);
    }
    writeLine(io.stdout, 'Client MCP configurations and agent-managed OAuth sessions would not be modified.');
    return 0;
  }

  if (!exists) {
    if (isJson) {
      writeLine(io.stdout, JSON.stringify({
        schemaVersion: '1',
        ok: true,
        command: 'account.logout',
        removed: false,
        path: credPath,
        clientConfigsPreserved: true,
        data: {
          removed: false,
          path: credPath,
          clientConfigsPreserved: true,
          message: 'No local credential file found.'
        },
        error: null
      }, null, 2));
      return 0;
    }
    writeLine(io.stdout, `No local XMemo credential file found at ${credPath}. Already logged out.`);
    writeLine(io.stdout, 'Client MCP configurations and agent-managed OAuth sessions were not modified.');
    return 0;
  }

  if (!yes) {
    if (isJson) {
      throw new UsageError('account logout requires --yes when run with --json.');
    }

    writeLine(io.stdout, 'The following local credential file will be removed:');
    writeLine(io.stdout, `  ${credPath}`);
    writeLine(io.stdout, '');
    writeLine(io.stdout, 'This will remove your stored XMemo login credentials.');
    writeLine(io.stdout, 'Client MCP configurations and agent-managed OAuth sessions will not be modified.');
    writeLine(io.stdout, 'Token values will not be displayed.');
    writeLine(io.stdout, '');
    writeLine(io.stdout, 'Proceed with logout? [y/N]');
    const answer = (await readLineFromStdin(io.stdin)).trim().toLowerCase();
    if (answer !== 'y' && answer !== 'yes') {
      writeLine(io.stdout, 'Logout cancelled. Credential file was not removed.');
      return 0;
    }
  }

  await fs.rm(credPath, { force: true });
  if (primaryExists && fallbackExists && skillFallbackPath && skillFallbackPath !== credPath) {
    await fs.rm(skillFallbackPath, { force: true });
  }

  if (isJson) {
    writeLine(io.stdout, JSON.stringify({
      schemaVersion: '1',
      ok: true,
      command: 'account.logout',
      removed: true,
      path: credPath,
      clientConfigsPreserved: true,
      data: {
        removed: true,
        path: credPath,
        clientConfigsPreserved: true
      },
      error: null
    }, null, 2));
    return 0;
  }

  writeLine(io.stdout, '✓ Logged out of XMemo account.');
  writeLine(io.stdout, `  Removed credential file: ${credPath}`);
  writeLine(io.stdout, '  Client MCP configurations and agent-managed OAuth sessions were not modified.');
  return 0;
}

const ACCOUNT_SERVICE_FLAGS = ['--timeout-ms', '--deadline', '--base-url', '--url', '--allow-legacy-credential', '--json'];

async function runAccountServiceGet(command, pathName, args, io) {
  const outputJson = hasFlag(args, '--json');
  try {
    assertKnownOptions(args, ACCOUNT_SERVICE_FLAGS);
    let endOfOptions = false;
    for (let i = 0; i < args.length; i += 1) {
      const token = args[i];
      if (!endOfOptions && token === '--') {
        endOfOptions = true;
        continue;
      }
      if (!endOfOptions && ['--timeout-ms', '--deadline', '--base-url', '--url'].includes(token)) {
        i += 1;
        continue;
      }
      if (endOfOptions || !token.startsWith('-')) {
        throw new UsageError(`${command.replaceAll('.', ' ')} does not accept positional arguments: ${token}`);
      }
    }
    const context = await serviceContext(args, io);
    const response = await context.client.request({
      method: 'GET',
      path: pathName,
      sideEffect: false,
      retry: 'bounded'
    });
    const data = response && typeof response === 'object' && Object.hasOwn(response, 'data') ? response.data : response;
    const meta = {
      ...(response?.meta ?? {}),
      ...(response?.etag ? { etag: response.etag } : {}),
      ...(response?.requestId ? { requestId: response.requestId } : {})
    };
    if (outputJson) writeSuccess(io, command, data, meta);
    else writeHumanServiceResult(io, command, data, meta);
    return 0;
  } catch (error) {
    if (outputJson) writeFailure(io, command, error);
    else writeHumanServiceFailure(io, error);
    return errorToExitCode(error);
  }
}

export async function accountCommand(args, io) {
  const subcommand = args[0] ?? 'help';

  if (subcommand === 'help' || subcommand === '--help' || subcommand === '-h' || subcommand === '--json') {
    if (subcommand.startsWith('-') && args.some((a) => a !== '--help' && a !== '-h' && a !== '--json')) {
      const badFlag = args.find((a) => a !== '--help' && a !== '-h' && a !== '--json');
      throw new UsageError(`Unknown account option: ${badFlag}`);
    }
    if (hasFlag(args, '--json')) {
      writeLine(io.stdout, JSON.stringify({
        schemaVersion: '1',
        ok: true,
        command: 'account',
        data: {
          subcommands: ['login', 'logout', 'status', 'whoami', 'usage', 'token'],
          description: 'Manage XMemo account authentication, credentials, and tokens.'
        },
        error: null
      }, null, 2));
      return 0;
    }
    return writeAccountHelp(io, subcommand);
  }

  const optionArgs = args.slice(1);
  if (hasFlag(optionArgs, '--help') || hasFlag(optionArgs, '-h')) {
    if ((subcommand === 'whoami' || subcommand === 'usage') && hasFlag(optionArgs, '--json')) {
      if (writeServiceHelpSchema(io, `account.${subcommand}`)) return 0;
    }
    return writeAccountHelp(io, subcommand);
  }

  if (subcommand === 'login') {
    return await loginCommand(optionArgs, io);
  }

  if (subcommand === 'logout') {
    return await accountLogout(optionArgs, io);
  }

  if (subcommand === 'status') {
    return await credentialStatusCommand(optionArgs, io, { mode: 'account' });
  }

  if (subcommand === 'whoami') {
    return await runAccountServiceGet('account.whoami', '/v1/auth/whoami', optionArgs, io);
  }

  if (subcommand === 'usage') {
    return await runAccountServiceGet('account.usage', '/v1/usage', optionArgs, io);
  }

  if (subcommand === 'token') {
    const tokenSub = optionArgs[0];
    if (hasFlag(optionArgs, '--help') || hasFlag(optionArgs, '-h')) {
      return writeTokenHelp(io, tokenSub);
    }
    if (!tokenSub || tokenSub === 'help' || tokenSub.startsWith('-')) {
      if (hasFlag(optionArgs, '--json')) {
        writeLine(io.stdout, JSON.stringify({
          schemaVersion: '1',
          ok: true,
          command: 'account.token',
          data: {
            subcommands: ['status', 'add', 'set']
          },
          error: null
        }, null, 2));
        return 0;
      }
      return writeTokenHelp(io, tokenSub);
    }
    if (tokenSub === 'status') {
      return await credentialStatusCommand(optionArgs.slice(1), io, { mode: 'token' });
    }
    if (tokenSub === 'add' || tokenSub === 'set') {
      return await tokenCommand(optionArgs, io);
    }
    throw new UsageError(`Unknown token command: ${tokenSub}`);
  }

  throw new UsageError(`Unknown account command: ${subcommand}`);
}
