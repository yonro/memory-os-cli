import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';

import { hasFlag, optionValue } from '../core/args.js';
import { CLI_VERSION, COMMAND_NAME } from '../core/constants.js';
import { UsageError } from '../core/errors.js';
import { readLineFromStdin, writeLine } from '../core/io.js';
import { assertRealAncestorWithinRoot, sanitizeSubprocessEnv, spawnSafeProcess, userHome } from '../core/runtime.js';
import {
  PINNED_SKILL_VERSION,
  PINNED_SKILL_INTEGRITY,
  PINNED_OPENCLAW_SKILL_NAME,
  PINNED_OPENCLAW_SKILL_VERSION
} from '../core/pins.js';
import {
  getClient,
  supportedSkillClientIds,
  supportedSkillClients
} from '../clients/registry.js';
import { resolveTargetClients } from '../core/target-resolver.js';

const DEFAULT_INSTALL_DIR = 'xmemo-skill';
const STRICT_SEMVER_REGEX = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

function extractPositionalArgs(args, optionsWithValues = []) {
  const positionals = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--') {
      positionals.push(...args.slice(i + 1));
      break;
    }
    if (optionsWithValues.includes(arg)) {
      i++;
      continue;
    }
    if (!arg.startsWith('-')) {
      positionals.push(arg);
    }
  }
  return positionals;
}

export function computeTarballIntegrity(buffer) {
  const hash = createHash('sha512').update(buffer).digest('base64');
  return `sha512-${hash}`;
}

export function verifyTarballIntegrity(tarballBufferOrPath, expectedIntegrity = PINNED_SKILL_INTEGRITY) {
  let buffer;
  if (typeof tarballBufferOrPath === 'string') {
    buffer = fsSync.readFileSync(tarballBufferOrPath);
  } else {
    buffer = tarballBufferOrPath;
  }
  const actual = computeTarballIntegrity(buffer);
  if (actual !== expectedIntegrity) {
    throw new UsageError(`Tarball integrity mismatch: expected "${expectedIntegrity}", got "${actual}". Refusing to extract.`);
  }
  return true;
}

export async function isXMemoSkillDirectory(targetDir) {
  try {
    const stat = await fs.lstat(targetDir).catch(() => null);
    if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) return false;
    const base = path.basename(targetDir);
    if (base !== 'xmemo-memory' && base !== 'xmemo-skill' && base !== 'xmemo') {
      return false;
    }
    const skillMdPath = path.join(targetDir, 'SKILL.md');
    const skillScriptPath = path.join(targetDir, 'scripts', 'xmemo-skill.mjs');
    const [hasScript, hasMd] = await Promise.all([
      fs.lstat(skillScriptPath).then((s) => !s.isSymbolicLink() && s.isFile()).catch(() => false),
      fs.lstat(skillMdPath).then((s) => !s.isSymbolicLink() && s.isFile()).catch(() => false)
    ]);
    if (!hasScript && !hasMd) return false;
    if (hasMd) {
      const content = await fs.readFile(skillMdPath, 'utf8');
      if (!/xmemo/i.test(content)) return false;
    }
    if (hasScript) {
      const scriptContent = await fs.readFile(skillScriptPath, 'utf8');
      if (!/SKILL_VERSION/i.test(scriptContent)) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export async function extractSkillVersionFromDirectory(targetDir) {
  try {
    const skillScriptPath = path.join(targetDir, 'scripts', 'xmemo-skill.mjs');
    const content = await fs.readFile(skillScriptPath, 'utf8');
    const match = content.match(/const SKILL_VERSION = '([^']+)';/);
    if (match?.[1]) return match[1];
  } catch {}
  try {
    const pkgJsonPath = path.join(targetDir, 'package.json');
    const pkg = JSON.parse(await fs.readFile(pkgJsonPath, 'utf8'));
    if (pkg?.version) return pkg.version;
  } catch {}
  return null;
}

export function clientSkillBackupDir(clientId, env, options = {}) {
  const home = userHome(env);
  const scopeSegment = options.project ? `${clientId}-project` : clientId;
  return path.join(home, '.xmemo', 'backups', 'skills', scopeSegment, 'xmemo-memory');
}

export async function backupSkillDirectory(targetDir, options = {}) {
  let backupDir;
  if (options.clientId) {
    backupDir = clientSkillBackupDir(options.clientId, options.env, { project: Boolean(options.project) });
  } else {
    const home = userHome(options.env);
    backupDir = path.join(home, '.xmemo', 'backups', 'skills', 'custom', path.basename(targetDir));
  }
  await fs.rm(backupDir, { recursive: true, force: true }).catch(() => {});
  await fs.mkdir(path.dirname(backupDir), { recursive: true });
  await fs.cp(targetDir, backupDir, { recursive: true });
  return backupDir;
}

export function writeSkillHelp(io) {
  writeLine(io.stdout, 'Skill commands:');
  writeLine(io.stdout, `  ${COMMAND_NAME} skill install [--client <id>|--all] [--project] [--global] [--dir <path>] [--dry-run] [--yes] [--force] [--json]`);
  writeLine(io.stdout, `  ${COMMAND_NAME} skill status [--client <id>|--all] [--json]`);
  writeLine(io.stdout, `  ${COMMAND_NAME} skill remove --client <id> [--project] [--yes] [--json]`);
  writeLine(io.stdout, `  ${COMMAND_NAME} skill update [--client <id>|--all] [--dry-run] [--yes] [--json]`);
  writeLine(io.stdout, '');
  writeLine(io.stdout, 'Install, inspect, and manage the verified XMemo Skill for AI agents.');
  return 0;
}

export async function skillCommand(args, io) {
  let subcommand = args[0] ?? 'help';
  if (subcommand === 'uninstall') {
    if (!hasFlag(args, '--json') && io.stderr?.isTTY) {
      writeLine(io.stderr, "Hint: 'xmemo skill uninstall' is an alias for 'xmemo skill remove'.");
    }
    subcommand = 'remove';
  }
  if (subcommand === 'help' || subcommand === '--help' || subcommand === '-h' || subcommand.startsWith('-') || hasFlag(args, '--help') || hasFlag(args, '-h')) {
    if (hasFlag(args, '--json')) {
      writeLine(io.stdout, JSON.stringify({
        schemaVersion: '1',
        ok: true,
        command: 'skill',
        data: {
          subcommands: ['install', 'status', 'remove', 'update'],
          supportedClients: supportedSkillClientIds()
        },
        error: null
      }, null, 2));
      return 0;
    }
    return writeSkillHelp(io);
  }

  const optionArgs = args.slice(1);
  if (hasFlag(optionArgs, '--help') || hasFlag(optionArgs, '-h')) {
    return writeSkillHelp(io);
  }

  if (subcommand === 'install') {
    return await skillInstall(optionArgs, io);
  }
  if (subcommand === 'status') {
    return await skillStatus(optionArgs, io);
  }
  if (subcommand === 'remove' || subcommand === 'uninstall') {
    if (subcommand === 'uninstall' && !hasFlag(optionArgs, '--json') && io.stderr?.isTTY) {
      writeLine(io.stderr, "Hint: 'xmemo skill uninstall' is an alias for 'xmemo skill remove'.");
    }
    return await skillRemove(optionArgs, io);
  }
  if (subcommand === 'update') {
    return await skillInstall(hasFlag(optionArgs, '--force') ? optionArgs : [...optionArgs, '--force'], io);
  }

  throw new UsageError(`Unknown skill command: ${subcommand}`);
}

export async function skillInstall(args, io) {
  const options = parseInstallOptions(args);
  const cwd = io.cwd ?? process.cwd();

  // Validate argument combinations
  if (options.client && options.all) {
    throw new UsageError('Cannot specify both --client and --all.');
  }
  if (options.client && options.dir) {
    throw new UsageError('Cannot specify both --client and --dir.');
  }
  if (options.all && options.dir) {
    throw new UsageError('Cannot specify both --all and --dir.');
  }
  if (options.project && !options.client) {
    throw new UsageError('--project requires --client <id>.');
  }
  if (options.global && !options.client) {
    throw new UsageError('--global requires --client <id>.');
  }
  if (options.project && options.global) {
    throw new UsageError('Cannot specify both --project and --global.');
  }

  // Explicit directory path passed via --dir or offline source via --from
  // (--from combined with --client/--all keeps the client routing below, which
  // handles a local source itself.)
  if (options.dir || (options.from && !options.client && !options.all)) {
    return await directorySkillInstall(options, cwd, io);
  }

  // Environment variable override for directory install when no client specified
  if (!options.client && !options.all && io.env?.XMEMO_SKILL_DIR) {
    return await directorySkillInstall({ ...options, dir: io.env.XMEMO_SKILL_DIR }, cwd, io);
  }

  // Target client resolution via target-resolver
  const targetClients = await resolveTargetClients('skill', args, io, { allowAll: true, allowMultiple: true });
  if (targetClients.length === 1) {
    return await clientSkillInstall({ ...options, client: targetClients[0].id }, cwd, io);
  }
  if (targetClients.length > 1) {
    return await clientSkillInstall({ ...options, client: null, all: true, resolvedClients: targetClients }, cwd, io);
  }

  throw new UsageError('No matching client detected; specify --client <id> (or --dir <path>).');
}

async function assertSafeSkillDirectoryTarget(target, cwd, env, force) {
  if (target === path.parse(target).root) {
    throw new UsageError('Refusing to install a skill into the filesystem root.');
  }
  const resolvedCwd = path.resolve(cwd);
  const resolvedHome = path.resolve(userHome(env));
  const norm = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
  if (norm(target) === norm(resolvedHome)) {
    throw new UsageError(`Refusing to install skill directly into the user home directory: ${target}`);
  }
  const relCwd = path.relative(norm(target), norm(resolvedCwd));
  if (relCwd === '' || (!relCwd.startsWith('..') && !path.isAbsolute(relCwd))) {
    throw new UsageError(`Refusing to install skill into the current working directory or its ancestor: ${target}`);
  }
  const lstat = await fs.lstat(target).catch(() => null);
  if (lstat) {
    if (lstat.isSymbolicLink()) {
      throw new UsageError(`Refusing to install skill into a symbolic link target: ${target}`);
    }
    if (lstat.isDirectory()) {
      if (fsSync.existsSync(path.join(target, '.git'))) {
        throw new UsageError(`Refusing to overwrite a Git repository root: ${target}`);
      }
      if (force) {
        const entries = await fs.readdir(target);
        if (entries.length > 0) {
          const hasSkillMd = fsSync.existsSync(path.join(target, 'SKILL.md'));
          const hasSkillScript = fsSync.existsSync(path.join(target, 'scripts', 'xmemo-skill.mjs'));
          if (!hasSkillMd && !hasSkillScript) {
            throw new UsageError(`Refusing to overwrite non-empty directory "${target}" with --force because it is not an XMemo skill directory.`);
          }
        }
      }
    }
  }
}

async function directorySkillInstall(options, cwd, io) {
  const rawTarget = options.dir ?? io.env?.XMEMO_SKILL_DIR ?? DEFAULT_INSTALL_DIR;
  const target = path.resolve(cwd, rawTarget);
  await assertSafeSkillDirectoryTarget(target, cwd, io.env, options.force);

  let fromInfo = null;
  if (options.from) {
    fromInfo = await validateFromSource(cwd, options.from);
    if (fromInfo.type === 'tgz' && options.integrity) {
      verifyTarballIntegrity(fromInfo.resolved, options.integrity);
    }
  }

  const installerArgs = ['install', '--target', target];
  if (options.dryRun) {
    installerArgs.push('--dry-run');
  }
  if (options.force) {
    installerArgs.push('--force');
  }
  installerArgs.push('--json');

  let tempPackDir = null;
  const cleanEnv = sanitizeEnv(io.env);

  try {
    let command;
    let cmdArgs;
    let sourceType;
    let spec;
    let networkUsed;

    if (fromInfo) {
      sourceType = 'local';
      spec = options.from;
      networkUsed = false;
      if (fromInfo.type === 'dir') {
        command = process.execPath;
        cmdArgs = [fromInfo.binPath, ...installerArgs];
      } else {
        const npmRunner = resolveNpmRunner(io.env);
        if (!npmRunner) {
          throw new UsageError('npm is not installed or not available on PATH. Use --from <dir|tgz> to install offline.');
        }
        command = npmRunner.command;
        cmdArgs = [...npmRunner.prefixArgs, 'exec', '--offline', '--package', fromInfo.resolved, '--', 'xmemo-skill', ...installerArgs];
      }
    } else {
      sourceType = 'npm';
      spec = options.version ?? PINNED_SKILL_VERSION;
      networkUsed = true;
      const npmRunner = resolveNpmRunner(io.env);
      if (!npmRunner) {
        if (options.dryRun) {
          if (options.json) {
            writeLine(io.stdout, JSON.stringify({
              ok: true,
              dryRun: true,
              package: '@xmemo/skill',
              spec,
              target,
              installed: false
            }, null, 2));
            return 0;
          }
          writeLine(io.stdout, `Would install XMemo Skill ${spec} to ${target}`);
          return 0;
        }
        throw new UsageError('npm is not installed or not available on PATH. Use --from <dir|tgz> to install offline.');
      }

      let expectedIntegrity = options.integrity;
      if (!expectedIntegrity) {
        if (!options.version || options.version === PINNED_SKILL_VERSION) {
          expectedIntegrity = PINNED_SKILL_INTEGRITY;
        } else {
          // Explicit --version <semver|latest> requires querying registry dist.integrity
          const viewArgs = [...npmRunner.prefixArgs, 'view', `@xmemo/skill@${spec}`, 'dist.integrity', '--json'];
          const viewCmdText = [npmRunner.command, ...viewArgs].join(' ');
          if (!options.json) {
            writeLine(io.stdout, `${options.dryRun ? 'Would run' : 'Running'}: ${viewCmdText}`);
          }
          let viewResult;
          try {
            viewResult = await executeSubprocess(npmRunner.command, viewArgs, io, cleanEnv, cwd);
          } catch (error) {
            if (error?.code === 'ENOENT') {
              throw new UsageError('npm is not installed or not available on PATH. Use --from <dir|tgz> to install offline.');
            }
            throw new UsageError(`Failed to execute ${npmRunner.command}: ${error.message}`);
          }
          if (viewResult.code !== 0) {
            const rawError = (viewResult.stderr || viewResult.stdout || '').trim();
            const isNetworkError = /ENOTFOUND|ETIMEDOUT|ECONNREFUSED|ECONNRESET|EAI_AGAIN|fetch failed|network|request to .* failed|404 Not Found|E404|ERR_SOCKET_TIMEOUT/i.test(rawError);
            if (isNetworkError) {
              throw new UsageError(`Failed to reach npm registry for @xmemo/skill@${spec}.\nError: ${rawError}\nUse --from <dir|tgz> to install offline without network access.`);
            }
            throw new UsageError(`Failed to query npm registry for @xmemo/skill@${spec}: ${rawError}`);
          }
          try {
            const parsed = JSON.parse(viewResult.stdout.trim());
            expectedIntegrity = typeof parsed === 'string' ? parsed.trim() : (parsed?.integrity || parsed?.['dist.integrity'] || '');
          } catch {
            expectedIntegrity = viewResult.stdout.trim().replace(/^"|"$/g, '');
          }
          if (!expectedIntegrity || !/^sha512-[A-Za-z0-9+/=]+$/.test(expectedIntegrity)) {
            throw new UsageError(`Invalid or missing integrity for @xmemo/skill@${spec} from npm registry.`);
          }
        }
      }

      tempPackDir = await fs.mkdtemp(path.join(os.tmpdir(), 'xmemo-skill-pack-'));
      const packArgs = [...npmRunner.prefixArgs, 'pack', `@xmemo/skill@${spec}`, '--pack-destination', tempPackDir, '--json'];
      const packCmdText = [npmRunner.command, ...packArgs].join(' ');
      if (!options.json) {
        writeLine(io.stdout, `${options.dryRun ? 'Would run' : 'Running'}: ${packCmdText}`);
      }

      let packResult;
      try {
        packResult = await executeSubprocess(npmRunner.command, packArgs, io, cleanEnv, cwd);
      } catch (error) {
        if (options.dryRun) {
          if (options.json) {
            writeLine(io.stdout, JSON.stringify({
              ok: true,
              dryRun: true,
              package: '@xmemo/skill',
              spec,
              target,
              installed: false
            }, null, 2));
            return 0;
          }
          writeLine(io.stdout, `Would install XMemo Skill ${spec} to ${target}`);
          return 0;
        }
        if (error?.code === 'ENOENT') {
          throw new UsageError('npm is not installed or not available on PATH. Use --from <dir|tgz> to install offline.');
        }
        throw new UsageError(`Failed to execute ${npmRunner.command}: ${error.message}`);
      }

      if (packResult.code !== 0) {
        const rawError = (packResult.stderr || packResult.stdout || '').trim();
        const isNetworkError = /ENOTFOUND|ETIMEDOUT|ECONNREFUSED|ECONNRESET|EAI_AGAIN|fetch failed|network|request to .* failed|404 Not Found|E404|ERR_SOCKET_TIMEOUT/i.test(rawError);
        if (isNetworkError) {
          throw new UsageError(`Failed to reach npm registry for @xmemo/skill@${spec}.\nError: ${rawError}\nUse --from <dir|tgz> to install offline without network access.`);
        }
        throw new UsageError(`npm pack failed for @xmemo/skill@${spec}: ${rawError}`);
      }

      let tgzPath = null;
      try {
        const packInfoList = JSON.parse(packResult.stdout.trim());
        if (Array.isArray(packInfoList) && packInfoList[0]?.filename) {
          tgzPath = path.join(tempPackDir, packInfoList[0].filename);
        }
      } catch {}

      if (!tgzPath || !fsSync.existsSync(tgzPath)) {
        const files = await fs.readdir(tempPackDir);
        const tgzFile = files.find((f) => f.endsWith('.tgz') || f.endsWith('.tar.gz'));
        if (tgzFile) {
          tgzPath = path.join(tempPackDir, tgzFile);
        }
      }

      if (!tgzPath || !fsSync.existsSync(tgzPath)) {
        throw new UsageError(`Downloaded tarball not found in ${tempPackDir}. Refusing to install.`);
      }

      verifyTarballIntegrity(tgzPath, expectedIntegrity);

      command = npmRunner.command;
      cmdArgs = [...npmRunner.prefixArgs, 'exec', '--offline', '--package', tgzPath, '--', 'xmemo-skill', ...installerArgs];
    }

    const execCommandText = [command, ...cmdArgs].join(' ');
    if (!options.json) {
      writeLine(io.stdout, `${options.dryRun ? 'Would run' : 'Running'}: ${execCommandText}`);
    }

    let result;
    try {
      result = await executeSubprocess(command, cmdArgs, io, cleanEnv, cwd);
    } catch (error) {
      if (options.dryRun) {
        if (options.json) {
          writeLine(io.stdout, JSON.stringify({
            ok: true,
            dryRun: true,
            package: '@xmemo/skill',
            spec,
            target,
            installed: false
          }, null, 2));
          return 0;
        }
        writeLine(io.stdout, `Would install XMemo Skill ${spec} to ${target}`);
        return 0;
      }
      if (error?.code === 'ENOENT') {
        throw new UsageError('npm is not installed or not available on PATH. Use --from <dir|tgz> to install offline.');
      }
      throw new UsageError(`Failed to execute child installer: ${error.message}`);
    }

    if (result.code !== 0) {
      const rawError = (result.stderr || result.stdout || '').trim();
      const cleanMsg = rawError.replace(/^Error:\s*/, '').split('\n')[0] ?? `exit code ${result.code}`;
      throw new UsageError(`Skill installation failed: ${cleanMsg}`);
    }

    const childReport = extractJsonReport(result.stdout);
    if (
      !childReport ||
      childReport.package !== '@xmemo/skill' ||
      !STRICT_SEMVER_REGEX.test(childReport.skillVersion) ||
      childReport.target !== target ||
      (options.dryRun && childReport.installed !== false)
    ) {
      throw new UsageError('Child installer did not return a valid installation report.');
    }

    const report = {
      package: childReport.package,
      cliVersion: CLI_VERSION,
      skillVersion: childReport.skillVersion,
      source: sourceType,
      spec,
      target,
      command: execCommandText,
      dryRun: options.dryRun,
      force: options.force,
      replaced: Boolean(childReport.replaced),
      installed: childReport.installed,
      networkUsed,
      tokenSent: false
    };

    if (options.json) {
      writeLine(io.stdout, JSON.stringify(report, null, 2));
    } else {
      writeLine(io.stdout, `${report.dryRun ? 'Would install' : 'Installed'} XMemo Skill ${report.skillVersion} to ${report.target}`);
      if (report.source === 'local') {
        writeLine(io.stdout, `Source: local (${report.spec}) (offline; no credential used)`);
      } else {
        writeLine(io.stdout, `Source: npm (@xmemo/skill@${report.spec}) (no credential used)`);
      }
    }
    return 0;
  } finally {
    if (tempPackDir) {
      await fs.rm(tempPackDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

async function nativeSkillInstall(client, options, cwd, io) {
  if (options.project) {
    throw new UsageError(`Client "${client.label}" does not support project-level skills.`);
  }

  const bin = client.skill?.bin ?? client.id;
  const ref = client.skill?.ref ?? PINNED_OPENCLAW_SKILL_NAME;
  const version = options.version ?? client.skill?.version ?? PINNED_OPENCLAW_SKILL_VERSION;
  const cmdArgs = [
    'skills',
    'install',
    ref,
    '--version',
    version,
    ...(options.global ? ['--global'] : []),
    ...(options.force ? ['--force'] : [])
  ];
  const fullCommand = [bin, ...cmdArgs];
  const cmdStr = fullCommand.join(' ');

  if (!options.json) {
    writeLine(io.stdout, `Install plan for ${client.label} skill:`);
    writeLine(io.stdout, `  Command: ${cmdStr}`);
  }

  if (options.dryRun) {
    if (options.json) {
      writeLine(io.stdout, JSON.stringify({
        ok: true,
        dryRun: true,
        client: client.id,
        command: fullCommand,
        executed: false
      }, null, 2));
    } else {
      writeLine(io.stdout, '[dry-run] Command not executed.');
    }
    return 0;
  }

  if (!options.yes) {
    if (options.json) {
      writeLine(io.stdout, JSON.stringify({
        ok: false,
        consentRequired: true,
        client: client.id,
        command: fullCommand,
        executed: false
      }, null, 2));
      return 0;
    }
    writeLine(io.stdout, '');
    writeLine(io.stdout, `Execute "${cmdStr}"? [y/N]`);
    const answer = (await readLineFromStdin(io.stdin)).trim().toLowerCase();
    if (answer !== 'y' && answer !== 'yes') {
      writeLine(io.stdout, 'Installation cancelled.');
      return 0;
    }
  }

  let result;
  try {
    result = await executeSubprocess(bin, cmdArgs, io, sanitizeEnv(io.env), cwd);
  } catch (err) {
    if (err?.code === 'ENOENT') {
      throw new UsageError(`${bin} is not installed or not available on PATH.`);
    }
    throw new UsageError(`Failed to execute ${bin}: ${err.message}`);
  }

  if (result.code !== 0) {
    const combined = `${result.stderr || ''}\n${result.stdout || ''}`;
    if (/already exists|already installed/i.test(combined) && !options.force) {
      throw new UsageError(`${client.label} skill already exists. Use --force to replace.\n${result.stderr || result.stdout}`);
    }
    throw new UsageError(`${bin} skills install failed (${result.code}):\n${result.stderr || result.stdout}`);
  }

  if (options.json) {
    writeLine(io.stdout, JSON.stringify({
      ok: true,
      client: client.id,
      skill: ref,
      version,
      global: Boolean(options.global),
      command: fullCommand,
      installed: true,
      stdout: result.stdout,
      stderr: result.stderr
    }, null, 2));
    return 0;
  }

  writeLine(io.stdout, `✓ ${client.label} skill ${ref}@${version} installed successfully.`);
  return 0;
}

async function clientSkillInstall(options, cwd, io) {
  const clientObj = options.client ? getClient(options.client) : null;
  if (clientObj?.skill?.kind === 'native') {
    return await nativeSkillInstall(clientObj, options, cwd, io);
  }

  const targets = [];
  if (options.client) {
    const client = getClient(options.client);
    if (!client) {
      throw new UsageError(`Unknown client: "${options.client}". Supported skill clients: ${supportedSkillClientIds().join(', ')}.`);
    }
    if (!client.skillDir) {
      throw new UsageError(`Client "${client.label}" does not support skill installation. Supported skill clients: ${supportedSkillClientIds().join(', ')}.`);
    }
    if (options.project && !client.supportsProjectSkill) {
      throw new UsageError(`Client "${client.label}" does not support project-level skills.`);
    }
    if (options.global && !client.supportsGlobalSkill) {
      throw new UsageError(`Client "${client.label}" does not support --global skills.`);
    }
    const resolvedTarget = path.resolve(client.skillDir(io.env, { project: options.project, global: options.global, cwd }));
    targets.push({
      client,
      target: resolvedTarget,
      project: options.project
    });
  } else if (options.all || options.resolvedClients) {
    const candidateList = options.resolvedClients ?? supportedSkillClients();
    for (const client of candidateList) {
      const clientObj = getClient(client.id) || client;
      if (clientObj?.skill?.kind === 'native') {
        continue;
      }
      const det = await clientObj.detect(io.env, { cwd });
      if (det?.detected || options.resolvedClients) {
        targets.push({
          client: clientObj,
          target: path.resolve(clientObj.skillDir(io.env, { project: false, cwd })),
          project: false
        });
      }
    }
    if (targets.length === 0) {
      if (options.json) {
        writeLine(io.stdout, JSON.stringify({
          ok: true,
          installed: false,
          targets: [],
          message: 'No supported clients with skill directories were detected.'
        }, null, 2));
        return 0;
      }
      writeLine(io.stdout, 'No supported clients with skill directories were detected.');
      return 0;
    }
  }

  // Pre-install checks: target safety, existing directories, and versions
  for (const t of targets) {
    await assertSafeSkillDirectoryTarget(t.target, cwd, io.env, options.force);
    if (options.project) {
      await assertRealAncestorWithinRoot(t.target, cwd, 'project skill directory');
    }
    const stat = await fs.lstat(t.target).catch(() => null);
    if (stat?.isSymbolicLink()) {
      throw new UsageError(`Refusing symbolic link skill target: "${t.target}"`);
    }
    if (stat) {
      t.exists = true;
      t.existingVersion = await extractSkillVersionFromDirectory(t.target);
      if (!options.force && !options.dryRun) {
        throw new UsageError(`Skill destination already exists: ${t.target} (version: ${t.existingVersion ?? 'unknown'}). Use --force to replace.`);
      }
    } else {
      t.exists = false;
      t.existingVersion = null;
    }
  }

  // Consent prompt unless --yes or --dry-run
  if (!options.yes && !options.dryRun) {
    if (options.json) {
      writeLine(io.stdout, JSON.stringify({
        ok: false,
        consentRequired: true,
        installed: false,
        targets: targets.map((t) => t.target)
      }, null, 2));
      return 0;
    }

    if (targets.length === 1) {
      writeLine(io.stdout, `Install XMemo skill to ${targets[0].target}? [y/N]`);
    } else {
      writeLine(io.stdout, 'Install XMemo skill to:');
      for (const t of targets) {
        writeLine(io.stdout, `  - ${t.target} (${t.client.label})`);
      }
      writeLine(io.stdout, 'Proceed with installation? [y/N]');
    }
    const answer = (await readLineFromStdin(io.stdin)).trim().toLowerCase();
    if (answer !== 'y' && answer !== 'yes') {
      writeLine(io.stdout, 'Installation cancelled.');
      return 0;
    }
  }

  // Dry run
  const spec = options.version ?? PINNED_SKILL_VERSION;
  if (options.dryRun) {
    if (options.json) {
      writeLine(io.stdout, JSON.stringify({
        ok: true,
        dryRun: true,
        targets: targets.map((t) => ({
          client: t.client.id,
          target: t.target,
          exists: t.exists,
          existingVersion: t.existingVersion,
          backup: t.exists ? clientSkillBackupDir(t.client.id, io.env, { project: Boolean(t.project) }) : null
        }))
      }, null, 2));
      return 0;
    }

    for (const t of targets) {
      if (t.exists) {
        const backupPath = clientSkillBackupDir(t.client.id, io.env, { project: Boolean(t.project) });
        writeLine(io.stdout, `Would backup ${t.target} to ${backupPath}`);
      }
      writeLine(io.stdout, `Would install XMemo Skill ${spec} to ${t.target}`);
    }
    return 0;
  }

  // Real execution
  let fromInfo = null;
  if (options.from) {
    fromInfo = await validateFromSource(cwd, options.from);
    if (fromInfo.type === 'tgz' && options.integrity) {
      verifyTarballIntegrity(fromInfo.resolved, options.integrity);
    }
  }

  let tempPackDir = null;
  const cleanEnv = sanitizeEnv(io.env);

  try {
    let command;
    let baseCmdArgs;
    let sourceType;
    let networkUsed;

    if (fromInfo) {
      sourceType = 'local';
      networkUsed = false;
      if (fromInfo.type === 'dir') {
        command = process.execPath;
        baseCmdArgs = [fromInfo.binPath, 'install'];
      } else {
        const npmRunner = resolveNpmRunner(io.env);
        if (!npmRunner) {
          throw new UsageError('npm is not installed or not available on PATH. Use --from <dir|tgz> to install offline.');
        }
        command = npmRunner.command;
        baseCmdArgs = [...npmRunner.prefixArgs, 'exec', '--offline', '--package', fromInfo.resolved, '--', 'xmemo-skill', 'install'];
      }
    } else {
      sourceType = 'npm';
      networkUsed = true;
      const npmRunner = resolveNpmRunner(io.env);
      if (!npmRunner) {
        throw new UsageError('npm is not installed or not available on PATH. Use --from <dir|tgz> to install offline.');
      }

      let expectedIntegrity = options.integrity;
      if (!expectedIntegrity) {
        if (!options.version || options.version === PINNED_SKILL_VERSION) {
          expectedIntegrity = PINNED_SKILL_INTEGRITY;
        } else {
          const viewArgs = [...npmRunner.prefixArgs, 'view', `@xmemo/skill@${spec}`, 'dist.integrity', '--json'];
          const viewResult = await executeSubprocess(npmRunner.command, viewArgs, io, cleanEnv, cwd);
          if (viewResult.code !== 0) {
            const rawError = (viewResult.stderr || viewResult.stdout || '').trim();
            const isNetworkError = /ENOTFOUND|ETIMEDOUT|ECONNREFUSED|ECONNRESET|EAI_AGAIN|fetch failed|network|request to .* failed|404 Not Found|E404|ERR_SOCKET_TIMEOUT/i.test(rawError);
            if (isNetworkError) {
              throw new UsageError(`Failed to reach npm registry for @xmemo/skill@${spec}.\nError: ${rawError}\nUse --from <dir|tgz> to install offline without network access.`);
            }
            throw new UsageError(`Failed to query npm registry for @xmemo/skill@${spec}: ${rawError}`);
          }
          try {
            const parsed = JSON.parse(viewResult.stdout.trim());
            expectedIntegrity = typeof parsed === 'string' ? parsed.trim() : (parsed?.integrity || parsed?.['dist.integrity'] || '');
          } catch {
            expectedIntegrity = viewResult.stdout.trim().replace(/^"|"$/g, '');
          }
          if (!expectedIntegrity || !/^sha512-[A-Za-z0-9+/=]+$/.test(expectedIntegrity)) {
            throw new UsageError(`Invalid or missing integrity for @xmemo/skill@${spec} from npm registry.`);
          }
        }
      }

      tempPackDir = await fs.mkdtemp(path.join(os.tmpdir(), 'xmemo-skill-pack-'));
      const packArgs = [...npmRunner.prefixArgs, 'pack', `@xmemo/skill@${spec}`, '--pack-destination', tempPackDir, '--json'];
      const packResult = await executeSubprocess(npmRunner.command, packArgs, io, cleanEnv, cwd);
      if (packResult.code !== 0) {
        const rawError = (packResult.stderr || packResult.stdout || '').trim();
        const isNetworkError = /ENOTFOUND|ETIMEDOUT|ECONNREFUSED|ECONNRESET|EAI_AGAIN|fetch failed|network|request to .* failed|404 Not Found|E404|ERR_SOCKET_TIMEOUT/i.test(rawError);
        if (isNetworkError) {
          throw new UsageError(`Failed to reach npm registry for @xmemo/skill@${spec}.\nError: ${rawError}\nUse --from <dir|tgz> to install offline without network access.`);
        }
        throw new UsageError(`npm pack failed for @xmemo/skill@${spec}: ${rawError}`);
      }

      let tgzPath = null;
      try {
        const packInfoList = JSON.parse(packResult.stdout.trim());
        if (Array.isArray(packInfoList) && packInfoList[0]?.filename) {
          tgzPath = path.join(tempPackDir, packInfoList[0].filename);
        }
      } catch {}

      if (!tgzPath || !fsSync.existsSync(tgzPath)) {
        const files = await fs.readdir(tempPackDir);
        const tgzFile = files.find((f) => f.endsWith('.tgz') || f.endsWith('.tar.gz'));
        if (tgzFile) {
          tgzPath = path.join(tempPackDir, tgzFile);
        }
      }

      if (!tgzPath || !fsSync.existsSync(tgzPath)) {
        throw new UsageError(`Downloaded tarball not found in ${tempPackDir}. Refusing to install.`);
      }

      verifyTarballIntegrity(tgzPath, expectedIntegrity);

      command = npmRunner.command;
      baseCmdArgs = [...npmRunner.prefixArgs, 'exec', '--offline', '--package', tgzPath, '--', 'xmemo-skill', 'install'];
    }

    // Backup existing directories outside the agent skills directory
    for (const t of targets) {
      if (t.exists && options.force) {
        t.backup = await backupSkillDirectory(t.target, { clientId: t.client.id, env: io.env, project: Boolean(t.project) });
      }
    }

    // Install to each target
    const reports = [];
    for (const t of targets) {
      const targetArgs = [...baseCmdArgs, '--target', t.target, ...(options.force ? ['--force'] : []), '--json'];
      const result = await executeSubprocess(command, targetArgs, io, cleanEnv, cwd);
      if (result.code !== 0) {
        const rawError = (result.stderr || result.stdout || '').trim();
        const cleanMsg = rawError.replace(/^Error:\s*/, '').split('\n')[0] ?? `exit code ${result.code}`;
        throw new UsageError(`Installation to ${t.target} failed: ${cleanMsg}`);
      }

      const childReport = extractJsonReport(result.stdout);
      if (!childReport || childReport.package !== '@xmemo/skill') {
        throw new UsageError(`Child installer did not return a valid installation report for ${t.target}.`);
      }

      reports.push({
        package: childReport.package,
        cliVersion: CLI_VERSION,
        skillVersion: childReport.skillVersion ?? PINNED_SKILL_VERSION,
        source: sourceType,
        spec,
        client: t.client.id,
        target: t.target,
        backup: t.backup ?? null,
        force: options.force,
        installed: true
      });
    }

    if (options.json) {
      writeLine(io.stdout, JSON.stringify(options.client ? reports[0] : { ok: true, installs: reports }, null, 2));
    } else {
      for (const r of reports) {
        writeLine(io.stdout, `Installed XMemo Skill ${r.skillVersion} to ${r.target}`);
        if (r.backup) {
          writeLine(io.stdout, `  Backup created: ${r.backup}`);
        }
      }
    }
    return 0;
  } finally {
    if (tempPackDir) {
      await fs.rm(tempPackDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

export async function skillStatus(args, io) {
  const optionsWithValues = ['--client'];
  const positionals = extractPositionalArgs(args, optionsWithValues);
  if (positionals.length > 0) {
    throw new UsageError(`Unexpected arguments for skill status: ${positionals.join(', ')}.`);
  }

  const clientId = optionValue(args, '--client');
  const all = hasFlag(args, '--all');
  const project = hasFlag(args, '--project');
  const isJson = hasFlag(args, '--json');
  const cwd = io.cwd ?? process.cwd();

  if (clientId && all) {
    throw new UsageError('Cannot specify both --client and --all.');
  }
  if (project && !clientId) {
    throw new UsageError('--project requires --client <id>.');
  }

  const targets = [];
  if (clientId) {
    const client = getClient(clientId);
    if (!client) {
      throw new UsageError(`Unknown client: "${clientId}". Supported skill clients: ${supportedSkillClientIds().join(', ')}.`);
    }
    if (!client.skillDir) {
      throw new UsageError(`Client "${client.label}" does not support skill installation. Supported skill clients: ${supportedSkillClientIds().join(', ')}.`);
    }
    if (project && !client.supportsProjectSkill) {
      throw new UsageError(`Client "${client.label}" does not support project-level skills.`);
    }
    const resolvedPath = path.resolve(client.skillDir(io.env, { project, cwd }));
    targets.push({
      client: client.id,
      label: client.label,
      scope: project ? 'project' : 'user',
      path: resolvedPath
    });
  } else {
    // All skill clients
    for (const c of supportedSkillClients()) {
      const clientObj = getClient(c.id);
      targets.push({
        client: clientObj.id,
        label: clientObj.label,
        scope: 'user',
        path: path.resolve(clientObj.skillDir(io.env, { project: false, cwd }))
      });
      if (clientObj.supportsProjectSkill) {
        const projectPath = path.resolve(clientObj.skillDir(io.env, { project: true, cwd }));
        targets.push({
          client: clientObj.id,
          label: clientObj.label,
          scope: 'project',
          path: projectPath
        });
      }
    }
  }

  // Check status for each target
  for (const t of targets) {
    const clientObj = getClient(t.client);
    if (clientObj?.skill?.kind === 'native') {
      const bin = clientObj.skill?.bin ?? clientObj.id;
      const ref = clientObj.skill?.ref ?? PINNED_OPENCLAW_SKILL_NAME;
      try {
        const res = await executeSubprocess(bin, ['skills', 'list'], io, sanitizeEnv(io.env), cwd);
        if (res.code === 0 && (res.stdout.includes(ref) || res.stdout.includes('xmemo'))) {
          t.installed = true;
          const match = res.stdout.match(/@xmemo\/xmemo@([0-9.]+)/) || res.stdout.match(/xmemo@([0-9.]+)/);
          t.version = match ? match[1] : (clientObj.skill?.version ?? PINNED_OPENCLAW_SKILL_VERSION);
        } else {
          t.installed = false;
          t.version = null;
        }
      } catch {
        t.installed = false;
        t.version = null;
      }
      continue;
    }
    const exists = await fs.stat(t.path).catch(() => null);
    if (exists && exists.isDirectory()) {
      t.installed = true;
      t.version = await extractSkillVersionFromDirectory(t.path);
    } else {
      t.installed = false;
      t.version = null;
    }
  }

  if (isJson) {
    writeLine(io.stdout, JSON.stringify({ ok: true, targets }, null, 2));
    return 0;
  }

  for (const t of targets) {
    writeLine(io.stdout, `Client: ${t.label} (${t.client})${t.scope ? ` [${t.scope}]` : ''}`);
    writeLine(io.stdout, `  Status: ${t.installed ? 'installed' : 'not installed'}`);
    writeLine(io.stdout, `  Path: ${t.path}`);
    if (t.installed) {
      writeLine(io.stdout, `  Version: ${t.version ?? 'unknown'}`);
    }
  }
  return 0;
}

export async function skillRemove(args, io) {
  const optionsWithValues = ['--client'];
  const allowedFlags = new Set(['--project', '--yes', '-y', '--dry-run', '--preview', '--json']);
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (token === '--') break;
    if (optionsWithValues.includes(token)) {
      i += 1;
      continue;
    }
    if (token.startsWith('-') && !allowedFlags.has(token)) {
      throw new UsageError(`Unknown skill remove option: ${token}`);
    }
  }
  const positionals = extractPositionalArgs(args, optionsWithValues);
  if (positionals.length > 0) {
    throw new UsageError(`Unexpected arguments for skill remove: ${positionals.join(', ')}.`);
  }

  let rawClient = optionValue(args, '--client');
  if (!rawClient) {
    const resolved = await resolveTargetClients('skill', args, io, { allowMultiple: false }).catch(() => null);
    if (resolved && resolved[0]) {
      rawClient = resolved[0].id;
    }
  }
  if (!rawClient) {
    throw new UsageError('skill remove requires --client <id>.');
  }

  const client = getClient(rawClient);
  if (!client) {
    throw new UsageError(`Unknown client: "${rawClient}". Supported skill clients: ${supportedSkillClientIds().join(', ')}.`);
  }
  if (!client.skillDir) {
    throw new UsageError(`Client "${client.label}" does not have a skill directory.`);
  }

  const project = hasFlag(args, '--project');
  if (project && !client.supportsProjectSkill) {
    throw new UsageError(`Client "${client.label}" does not support project-level skills.`);
  }

  const cwd = io.cwd ?? process.cwd();
  const isJson = hasFlag(args, '--json');
  const yes = hasFlag(args, '--yes') || hasFlag(args, '-y');
  const dryRun = hasFlag(args, '--dry-run') || hasFlag(args, '--preview');

  if (client.skill?.kind === 'native') {
    const bin = client.skill?.bin ?? client.id;
    const ref = client.skill?.ref ?? PINNED_OPENCLAW_SKILL_NAME;
    let isInstalled = false;
    try {
      const checkRes = await executeSubprocess(bin, ['skills', 'list'], io, sanitizeEnv(io.env), cwd);
      if (checkRes.code === 0 && (checkRes.stdout.includes(ref) || checkRes.stdout.includes('xmemo'))) {
        isInstalled = true;
      }
    } catch {}

    if (!isInstalled) {
      if (isJson) {
        writeLine(io.stdout, JSON.stringify({
          ok: true,
          dryRun: dryRun || undefined,
          removed: false,
          client: client.id,
          reason: 'not_installed'
        }, null, 2));
        return 0;
      }
      writeLine(io.stdout, `Skill is not installed for ${client.label}.`);
      return 0;
    }

    const removeBinary = 'clawhub';
    const removeCmd = [removeBinary, 'uninstall', ref];
    const removeCmdStr = removeCmd.join(' ');

    if (dryRun) {
      if (isJson) {
        writeLine(io.stdout, JSON.stringify({
          ok: true,
          dryRun: true,
          removed: false,
          wouldRemove: true,
          client: client.id,
          command: removeCmd
        }, null, 2));
        return 0;
      }
      writeLine(io.stdout, `[dry-run] Would remove XMemo skill for ${client.label} via "${removeCmdStr}".`);
      return 0;
    }

    let clawhubAvailable = false;
    try {
      const probeRes = await executeSubprocess(removeBinary, ['--version'], io, sanitizeEnv(io.env), cwd);
      if (probeRes.code === 0) {
        clawhubAvailable = true;
      }
    } catch {}

    if (!clawhubAvailable) {
      if (isJson) {
        writeLine(io.stdout, JSON.stringify({
          ok: false,
          removed: false,
          client: client.id,
          command: removeCmd,
          error: `${removeBinary}_not_found`,
          message: `${removeBinary} is not installed or not available on PATH. Run "${removeCmdStr}" to remove the skill.`
        }, null, 2));
        return 1;
      }
      writeLine(io.stderr, `${removeBinary} is not installed or not available on PATH.`);
      writeLine(io.stderr, `To remove this skill, install ${removeBinary} and run: ${removeCmdStr}`);
      return 1;
    }

    if (!yes) {
      if (isJson) {
        writeLine(io.stdout, JSON.stringify({
          ok: false,
          removed: false,
          consentRequired: true,
          client: client.id,
          command: removeCmd
        }, null, 2));
        return 0;
      }
      writeLine(io.stdout, `Remove XMemo skill for ${client.label} via "${removeCmdStr}"? [y/N]`);
      const answer = (await readLineFromStdin(io.stdin)).trim().toLowerCase();
      if (answer !== 'y' && answer !== 'yes') {
        writeLine(io.stdout, 'Removal cancelled.');
        return 0;
      }
    }

    let result;
    try {
      result = await executeSubprocess(removeBinary, ['uninstall', ref], io, sanitizeEnv(io.env), cwd);
    } catch (err) {
      if (err?.code === 'ENOENT') {
        writeLine(io.stderr, `${removeBinary} is not installed or not available on PATH.`);
        writeLine(io.stderr, `To remove this skill, install ${removeBinary} and run: ${removeCmdStr}`);
        return 1;
      }
      throw new UsageError(`Failed to execute ${removeBinary}: ${err.message}`);
    }

    if (result.code !== 0) {
      throw new UsageError(`${removeBinary} uninstall failed (${result.code}):\n${result.stderr || result.stdout}`);
    }

    if (isJson) {
      writeLine(io.stdout, JSON.stringify({
        ok: true,
        removed: true,
        client: client.id,
        command: removeCmd
      }, null, 2));
      return 0;
    }

    writeLine(io.stdout, `✓ Removed XMemo skill for ${client.label}.`);
    return 0;
  }

  const targetPath = path.resolve(client.skillDir(io.env, { project, cwd }));
  await assertSafeSkillDirectoryTarget(targetPath, cwd, io.env, false);
  if (project) {
    await assertRealAncestorWithinRoot(targetPath, cwd, 'project skill directory');
  }

  const stat = await fs.lstat(targetPath).catch(() => null);
  if (stat?.isSymbolicLink()) {
    throw new UsageError(`Refusing to remove symbolic link skill target: "${targetPath}"`);
  }
  if (!stat || !stat.isDirectory()) {
    if (isJson) {
      writeLine(io.stdout, JSON.stringify({
        ok: true,
        removed: false,
        client: client.id,
        target: targetPath,
        reason: 'not_installed'
      }, null, 2));
      return 0;
    }
    writeLine(io.stdout, `Skill is not installed for ${client.label} at ${targetPath}.`);
    return 0;
  }

  // Safety check: verify folder is an XMemo skill
  const isSkill = await isXMemoSkillDirectory(targetPath);
  if (!isSkill) {
    throw new UsageError(`Refusing to remove "${targetPath}": not an XMemo skill folder.`);
  }

  if (dryRun) {
    if (isJson) {
      writeLine(io.stdout, JSON.stringify({
        ok: true,
        dryRun: true,
        removed: false,
        wouldRemove: true,
        client: client.id,
        target: targetPath
      }, null, 2));
      return 0;
    }
    writeLine(io.stdout, `[dry-run] Would remove XMemo skill for ${client.label} from ${targetPath}.`);
    return 0;
  }

  // Consent prompt
  if (!yes) {
    if (isJson) {
      writeLine(io.stdout, JSON.stringify({
        ok: false,
        removed: false,
        consentRequired: true,
        client: client.id,
        target: targetPath
      }, null, 2));
      return 0;
    }

    writeLine(io.stdout, `Remove XMemo skill for ${client.label} from ${targetPath}? [y/N]`);
    const answer = (await readLineFromStdin(io.stdin)).trim().toLowerCase();
    if (answer !== 'y' && answer !== 'yes') {
      writeLine(io.stdout, 'Removal cancelled.');
      return 0;
    }
  }

  const backupDir = clientSkillBackupDir(client.id, io.env, { project });
  const backupExists = await fs.stat(backupDir).then((s) => s.isDirectory()).catch(() => false);

  await fs.rm(targetPath, { recursive: true, force: true });
  if (isJson) {
    writeLine(io.stdout, JSON.stringify({
      ok: true,
      removed: true,
      client: client.id,
      target: targetPath,
      backup: backupExists ? backupDir : null
    }, null, 2));
  } else {
    writeLine(io.stdout, `✓ Removed XMemo skill for ${client.label} from ${targetPath}`);
    if (backupExists) {
      writeLine(io.stdout, `  Backup preserved at: ${backupDir}`);
    }
  }
  return 0;
}

function parseInstallOptions(args) {
  const flags = new Set(['--dry-run', '--preview', '--force', '--json', '--yes', '-y', '--project', '--global', '--all']);
  const optionsWithValues = ['--client', '--dir', '--target', '--version', '--from', '--integrity'];
  const seen = new Set();
  let client = null;
  let dir = null;
  let version = null;
  let from = null;
  let integrity = null;

  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (token === '--') break;
    const eqIdx = token.startsWith('--') ? token.indexOf('=') : -1;
    if (eqIdx !== -1) {
      const flagName = token.slice(0, eqIdx);
      if (!optionsWithValues.includes(flagName)) throw new UsageError(`Unknown skill install option: ${flagName}`);
      if (seen.has(flagName)) throw new UsageError(`Duplicate option: ${flagName}.`);
      const val = optionValue(args, flagName);
      if (flagName === '--client') client = val;
      if (flagName === '--dir' || flagName === '--target') dir = val;
      if (flagName === '--version') version = val;
      if (flagName === '--from') from = val;
      if (flagName === '--integrity') integrity = val;
      seen.add(flagName);
      continue;
    }
    if (optionsWithValues.includes(token)) {
      if (seen.has(token)) throw new UsageError(`Duplicate option: ${token}.`);
      const val = optionValue(args, token);
      if (token === '--client') client = val;
      if (token === '--dir' || token === '--target') dir = val;
      if (token === '--version') version = val;
      if (token === '--from') from = val;
      if (token === '--integrity') integrity = val;
      seen.add(token);
      index += 1;
      continue;
    }
    if (!flags.has(token)) throw new UsageError(`Unknown skill install option: ${token}`);
    if (seen.has(token)) throw new UsageError(`Duplicate option: ${token}.`);
    seen.add(token);
  }

  if (version && from) {
    throw new UsageError('Cannot specify both --version and --from.');
  }

  if (version && version !== 'latest' && !STRICT_SEMVER_REGEX.test(version)) {
    throw new UsageError(`Invalid --version: "${version}". Must be a valid semver (e.g. 1.1.25) or "latest".`);
  }

  return {
    client,
    dir,
    version,
    from,
    integrity,
    project: hasFlag(args, '--project'),
    global: hasFlag(args, '--global'),
    all: hasFlag(args, '--all'),
    dryRun: hasFlag(args, '--dry-run') || hasFlag(args, '--preview'),
    force: hasFlag(args, '--force'),
    yes: hasFlag(args, '--yes') || hasFlag(args, '-y'),
    json: hasFlag(args, '--json')
  };
}

async function validateFromSource(cwd, fromArg) {
  const resolved = path.resolve(cwd, fromArg);
  let stat;
  try {
    stat = await fs.stat(resolved);
  } catch (error) {
    if (error?.code === 'ENOENT') {
      throw new UsageError(`Source specified by --from does not exist: ${resolved}`);
    }
    throw error;
  }

  if (stat.isDirectory()) {
    const pkgPath = path.join(resolved, 'package.json');
    let pkg;
    try {
      pkg = JSON.parse(await fs.readFile(pkgPath, 'utf8'));
    } catch {
      throw new UsageError(`Invalid --from directory: ${resolved} is not an @xmemo/skill package (missing or invalid package.json).`);
    }
    if (pkg?.name !== '@xmemo/skill') {
      throw new UsageError(`Invalid --from directory: package.json name must be "@xmemo/skill", got "${pkg?.name}".`);
    }

    const binPath = path.join(resolved, 'bin', 'install.mjs');
    const binStat = await fs.stat(binPath).catch(() => null);
    if (!binStat?.isFile()) {
      throw new UsageError(`Invalid --from directory: ${resolved} missing bin/install.mjs.`);
    }

    const skillPath = path.join(resolved, 'skill');
    const skillStat = await fs.stat(skillPath).catch(() => null);
    if (!skillStat?.isDirectory()) {
      throw new UsageError(`Invalid --from directory: ${resolved} missing skill/ directory.`);
    }

    return { type: 'dir', resolved, binPath };
  }

  if (stat.isFile()) {
    if (!resolved.endsWith('.tgz') && !resolved.endsWith('.tar.gz')) {
      throw new UsageError(`Invalid --from file: ${resolved}. Must be an npm package tarball (.tgz).`);
    }
    return { type: 'tgz', resolved };
  }

  throw new UsageError(`Invalid --from source: ${resolved}. Must be a package directory or .tgz tarball.`);
}

export function sanitizeEnv(baseEnv) {
  const source = baseEnv ?? process.env;
  const env = { ...source };
  const hasPath = Object.keys(env).some((k) => k.toUpperCase() === 'PATH');
  if (!hasPath) {
    if (process.env.PATH) env.PATH = process.env.PATH;
    if (process.env.Path) env.Path = process.env.Path;
  }
  if (!env.HOME && process.env.HOME) env.HOME = process.env.HOME;
  if (!env.USERPROFILE && process.env.USERPROFILE) env.USERPROFILE = process.env.USERPROFILE;
  if (!env.SYSTEMROOT && process.env.SYSTEMROOT) env.SYSTEMROOT = process.env.SYSTEMROOT;
  if (!env.SystemRoot && process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
  if (!env.ComSpec && process.env.ComSpec) env.ComSpec = process.env.ComSpec;

  const cleaned = sanitizeSubprocessEnv(env);
  for (const key of Object.keys(cleaned)) {
    if (key.startsWith('XMEMO_') && key !== 'XMEMO_SKILL_DIR') {
      delete cleaned[key];
    }
  }
  return cleaned;
}

function resolveNpmRunner(env = process.env) {
  const pathVal = env?.PATH ?? env?.Path;
  if (pathVal === '') {
    return null;
  }
  if (process.platform === 'win32') {
    const execPath = env?.npm_execpath ?? process.env.npm_execpath;
    if (execPath && (execPath.endsWith('npm-cli.js') || execPath.endsWith('npm-cli.mjs')) && fsSync.existsSync(execPath)) {
      return { command: process.execPath, prefixArgs: [execPath] };
    }
    const standardNpmCli = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
    if (fsSync.existsSync(standardNpmCli)) {
      return { command: process.execPath, prefixArgs: [standardNpmCli] };
    }
    const appData = env?.APPDATA ?? process.env.APPDATA;
    const appDataNpmCli = appData
      ? path.join(appData, 'npm', 'node_modules', 'npm', 'bin', 'npm-cli.js')
      : null;
    if (appDataNpmCli && fsSync.existsSync(appDataNpmCli)) {
      return { command: process.execPath, prefixArgs: [appDataNpmCli] };
    }
    const dirs = String(pathVal ?? process.env.Path ?? process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
    for (const dir of dirs) {
      const candidate = path.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js');
      if (fsSync.existsSync(candidate)) {
        return { command: process.execPath, prefixArgs: [candidate] };
      }
    }
    return null;
  }
  return { command: 'npm', prefixArgs: [] };
}

export async function executeSubprocess(command, args, io, env, cwd) {
  return await spawnSafeProcess(command, args, io, { env, cwd, stream: false, allowSecretEnv: false });
}

function extractJsonReport(stdout) {
  let lastReport = null;
  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < stdout.length; i++) {
    const ch = stdout[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && inString) {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (!inString) {
      if (ch === '{') {
        if (depth === 0) start = i;
        depth++;
      } else if (ch === '}') {
        depth--;
        if (depth === 0 && start !== -1) {
          try {
            const parsed = JSON.parse(stdout.slice(start, i + 1));
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              lastReport = parsed;
            }
          } catch {
            // ignore non-JSON or invalid syntax
          }
          start = -1;
        }
      }
    }
  }
  return lastReport;
}
