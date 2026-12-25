import {
  CLI_VERSION,
  COMMAND_NAME,
  PACKAGE_NAME
} from './core/constants.js';
import {
  authCommand,
  loginCommand,
  tokenCommand
} from './commands/auth.js';
import { accountCommand } from './commands/account.js';
import {
  discoveryCommand,
  doctorCommand,
  smokeCommand,
  statusCommand
} from './commands/diagnostics.js';
import { mcpCommand } from './commands/mcp.js';
import { profileCommand } from './commands/profile.js';
import { setupCommand } from './commands/setup.js';
import { uninstallCommand } from './commands/uninstall.js';
import { updateCommand } from './commands/update.js';
import { skillCommand } from './commands/skill.js';
import { pluginCommand } from './commands/plugin.js';
import { initCommand } from './commands/init.js';
import { envCommand, writePrivacy } from './config/env.js';
import { UsageError } from './core/errors.js';
import { sanitizeSensitiveValue } from './shared/origin-guard.js';
import { sanitizeTerminalText } from './core/runtime.js';
import { writeHelp, writeHelpJson } from './ui/help.js';
import { defaultIo, writeLine } from './core/io.js';
import { contextCommand, memoryCommand, restartCommand, stateCommand } from './commands/service.js';
import { knowledgeCommand } from './commands/knowledge.js';
import { dreamCommand } from './commands/dream.js';
import { cloudSkillCommand } from './commands/cloud-skill.js';
import { projectCommand } from './commands/project.js';
import { GLOBAL_BOOLEAN_FLAGS, hasFlag, optionsBeforeTerminator, parseDurationMs } from './core/args.js';
import { errorToExitCode } from './api/errors.js';
import { writeFailure } from './api/envelope.js';

function emitDeprecationHint(io, message, args) {
  const isJson = hasFlag(args, '--json');
  const isHelp = hasFlag(args, '--help') || hasFlag(args, '-h') || optionsBeforeTerminator(args).includes('help');
  if (!isJson && !isHelp) {
    writeLine(io.stderr, message);
  }
}

export async function run(args, io = defaultIo()) {
  try {
    args = normalizeCliArgs(args);
    const command = args[0] ?? 'help';

    if (command === '--help' || command === '-h') {
      if (hasFlag(args, '--json')) {
        writeHelpJson(io);
        return 0;
      }
      writeHelp(io);
      return 0;
    }

    if (command === 'help') {
      const subArgs = optionsBeforeTerminator(args.slice(1));
      const nonFlagArgs = subArgs.filter((a) => a && !a.startsWith('-'));
      if (nonFlagArgs.length === 0 || nonFlagArgs[0] === 'help') {
        if (hasFlag(args, '--json')) {
          writeHelpJson(io);
          return 0;
        }
        writeHelp(io);
        return 0;
      }
      const forwarded = subArgs.filter((a) => a !== 'help' && a !== '--help' && a !== '-h' && a !== '--json');
      return await run([...forwarded, '--help', ...(hasFlag(args, '--json') ? ['--json'] : [])], io);
    }

    if (command === '--version' || command === '-v' || command === 'version') {
      if (hasFlag(args, '--help') || hasFlag(args, '-h')) {
        writeHelp(io);
        return 0;
      }
      if (hasFlag(args, '--json')) {
        writeLine(io.stdout, JSON.stringify({
          schemaVersion: '1',
          ok: true,
          command: 'version',
          data: {
            package: PACKAGE_NAME,
            version: CLI_VERSION
          },
          error: null
        }, null, 2));
        return 0;
      }
      writeLine(io.stdout, CLI_VERSION);
      return 0;
    }

    if (command === 'update' || command === '--update') {
      return await updateCommand(args.slice(1), io);
    }

    if (command === 'doctor') {
      return await doctorCommand(args.slice(1), io);
    }

    if (command === 'discovery') {
      emitDeprecationHint(io, "Note: 'xmemo discovery' is deprecated and will be removed in a future release. Use 'xmemo doctor --discovery' instead.", args);
      return await discoveryCommand(args.slice(1), io);
    }

    if (command === 'status') {
      return await statusCommand(args.slice(1), io);
    }

    if (command === 'setup') {
      return await setupCommand(args.slice(1), io);
    }

    if (command === 'skill') {
      return await skillCommand(args.slice(1), io);
    }

    if (command === 'plugin') {
      return await pluginCommand(args.slice(1), io);
    }

    if (command === 'uninstall') {
      return await uninstallCommand(args.slice(1), io);
    }

    if (command === 'account') {
      return await accountCommand(args.slice(1), io);
    }

    if (command === 'login') {
      emitDeprecationHint(io, "Note: 'xmemo login' is deprecated and will be removed in a future release. Use 'xmemo account login' instead.", args);
      return await loginCommand(args.slice(1), io);
    }

    if (command === 'auth') {
      const sub = args[1];
      if (sub === 'status') {
        emitDeprecationHint(io, "Note: 'xmemo auth status' is deprecated and will be removed in a future release. Use 'xmemo account status' instead.", args);
      } else {
        emitDeprecationHint(io, "Note: 'xmemo auth' is deprecated and will be removed in a future release. Use 'xmemo account' instead.", args);
      }
      return await authCommand(args.slice(1), io);
    }

    if (command === 'auth-status') {
      emitDeprecationHint(io, "Note: 'xmemo auth-status' is deprecated and will be removed in a future release. Use 'xmemo account status' instead.", args);
      return await authCommand(['status', ...args.slice(1)], io);
    }

    if (command === 'token') {
      const sub = args[1];
      const targetSub = sub && ['status', 'add', 'set'].includes(sub) ? ` ${sub}` : '';
      emitDeprecationHint(io, `Note: 'xmemo token${targetSub}' is deprecated and will be removed in a future release. Use 'xmemo account token${targetSub}' instead.`, args);
      return await tokenCommand(args.slice(1), io);
    }

    if (command === 'mcp') {
      return await mcpCommand(args.slice(1), io);
    }

    if (command === 'profile') {
      return await profileCommand(args.slice(1), io);
    }

    if (command === 'smoke') {
      emitDeprecationHint(io, "Note: 'xmemo smoke' is deprecated and will be removed in a future release. Use 'xmemo doctor --client codex --smoke' instead.", args);
      return await smokeCommand(args.slice(1), io);
    }

    if (command === 'env') {
      return envCommand(args.slice(1), io);
    }

    if (command === 'privacy') {
      if (hasFlag(args, '--help') || hasFlag(args, '-h')) {
        writeHelp(io);
        return 0;
      }
      writePrivacy(io, { json: hasFlag(args, '--json') });
      return 0;
    }

    if (command === 'init' || command === 'start') {
      return await initCommand(args.slice(1), io, { commandName: command });
    }

    if (command === 'memory') return await memoryCommand(args.slice(1), io);
    if (command === 'project') return await projectCommand(args.slice(1), io);
    if (command === 'context') return await contextCommand(args.slice(1), io);
    if (command === 'state') return await stateCommand(args.slice(1), io);
    if (command === 'restart') return await restartCommand(args.slice(1), io);
    if (command === 'knowledge') return await knowledgeCommand(args.slice(1), io);
    if (command === 'dream') return await dreamCommand(args.slice(1), io);
    if (command === 'cloud-skill') return await cloudSkillCommand(args.slice(1), io);

    const safeUnknown = sanitizeSensitiveValue(sanitizeTerminalText(command, 80))
      .replace(/([a-z][a-z0-9+.-]*:\/\/)([^/\s@]+)@/gi, '$1[REDACTED]@');
    throw new UsageError(`Unknown command: ${safeUnknown}`);
  } catch (error) {
    if (hasFlag(args, '--json')) {
      const leading = [];
      for (const token of optionsBeforeTerminator(args)) {
        if (token.startsWith('-')) {
          if (token === '--json') continue;
          break;
        }
        if (/^[a-z][a-z0-9-]*$/.test(token)) {
          leading.push(token);
        } else {
          break;
        }
        const maxLeading = leading[0] === 'project' ? 3 : 2;
        if (leading.length === maxLeading) break;
      }
      const commandName = leading.join('.') || 'command';
      writeFailure(io, commandName, error);
      if (error instanceof UsageError) {
        writeLine(io.stderr, `Error: ${error.message}`);
        writeLine(io.stderr, `Run \`${COMMAND_NAME} help\` for usage.`);
        return 2;
      }
      writeLine(io.stderr, `Unexpected error: ${error.message}`);
      return errorToExitCode(error);
    }
    if (error instanceof UsageError) {
      writeLine(io.stderr, `Error: ${error.message}`);
      writeLine(io.stderr, `Run \`${COMMAND_NAME} help\` for usage.`);
      return 2;
    }

    writeLine(io.stderr, `Unexpected error: ${error.message}`);
    return 1;
  }
}

function normalizeCliArgs(args) {
  const expanded = [];
  let endOfOptions = false;
  // `--project` is a boolean for `skill`, but `memory list --project <name>`
  // takes a value, so its `=` form must not be rejected there.
  const isMemoryCommand = args.find((argument) => typeof argument === 'string' && !argument.startsWith('-')) === 'memory';
  for (const argument of args) {
    if (endOfOptions) {
      expanded.push(argument);
      continue;
    }
    if (argument === '--') {
      endOfOptions = true;
      expanded.push(argument);
      continue;
    }
    const equalOption = /^--([^=]+)=(.*)$/u.exec(argument);
    if (equalOption) {
      const [, optName, optVal] = equalOption;
      if (GLOBAL_BOOLEAN_FLAGS.has(`--${optName}`) && !(optName === 'project' && isMemoryCommand)) {
        throw new UsageError(`Option --${optName} does not take a value.`);
      }
      if (
        optVal.startsWith('-')
        && optVal !== '-'
        && optName !== 'timeout'
        && optName !== 'wait-timeout'
        && optName !== 'execution-timeout'
      ) {
        expanded.push(argument);
      } else {
        expanded.push(`--${optName}`, optVal);
      }
    } else {
      expanded.push(argument);
    }
  }
  for (let index = 0; index < expanded.length; index += 1) {
    if (expanded[index] === '--') break;
    if (expanded[index] === '--timeout') {
      expanded[index] = '--timeout-ms';
      expanded[index + 1] = String(parseDurationMs(expanded[index + 1], '--timeout'));
    }
    if (expanded[index] === '--wait-timeout') {
      expanded[index + 1] = String(parseDurationMs(expanded[index + 1], '--wait-timeout'));
    }
    if (expanded[index] === '--execution-timeout') {
      const milliseconds = parseDurationMs(expanded[index + 1], '--execution-timeout');
      if (milliseconds % 1000 !== 0) throw new UsageError('--execution-timeout must be expressed in whole seconds.');
      expanded[index] = '--timeout-seconds';
      expanded[index + 1] = String(milliseconds / 1000);
    }
  }
  // --json is a global flag: accept it before a command without giving it
  // precedence over the command router, while preserving `--valued-flag --json`
  // in place so missing option values are caught instead of stealing positionals.
  const marker = expanded.indexOf('--');
  const optionArgs = marker === -1 ? expanded : expanded.slice(0, marker);
  const bodyArgs = marker === -1 ? [] : expanded.slice(marker);
  const kept = [];
  const hoistedJson = [];
  for (let i = 0; i < optionArgs.length; i += 1) {
    const tok = optionArgs[i];
    if (tok === '--json') {
      const prev = i > 0 ? optionArgs[i - 1] : null;
      const prevExpectsValue = Boolean(
        prev
        && prev.startsWith('--')
        && !prev.includes('=')
        && !GLOBAL_BOOLEAN_FLAGS.has(prev)
        && prev !== '--services'
      );
      if (prevExpectsValue) {
        kept.push(tok);
      } else {
        hoistedJson.push(tok);
      }
    } else {
      kept.push(tok);
    }
  }
  return [...kept, ...hoistedJson, ...bodyArgs];
}

