import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pluginRelativePath = path.join('plugins', 'xmemo');
const pluginSchema = 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json';
const mcpSchema = 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json';
const allowedManifestKeys = new Set([
  '$schema',
  'name',
  'version',
  'description',
  'author',
  'homepage',
  'repository',
  'license',
  'keywords',
  'extensions'
]);
const requiredManifestKeys = [
  'name',
  'version',
  'description',
  'author',
  'homepage',
  'repository',
  'license',
  'keywords'
];
const allowedRemoteServerKeys = new Set(['type', 'url', 'headers']);
const expectedMcpUrl = 'https://xmemo.dev/mcp';
const expectedAttributionHeader = 'X-Memory-OS-Agent-ID';
const expectedAttributionValue = 'github-copilot';
const credentialHeaderNames = new Set([
  'authorization',
  'proxy-authorization',
  'cookie',
  'set-cookie',
  'api-key',
  'x-api-key',
  'x-api-token',
  'x-auth-token',
  'x-access-token',
  'access-token'
]);

export async function loadAgentPluginState(root = repositoryRoot) {
  const pluginRoot = path.join(root, pluginRelativePath);
  const [packageJson, manifest, mcpConfig, skillMarkdown, readmeMarkdown] = await Promise.all([
    readJson(path.join(root, 'package.json')),
    readJson(path.join(pluginRoot, 'plugin.json')),
    readJson(path.join(pluginRoot, 'mcp.json')),
    fs.readFile(path.join(pluginRoot, 'skills', 'xmemo', 'SKILL.md'), 'utf8'),
    fs.readFile(path.join(pluginRoot, 'README.md'), 'utf8')
  ]);

  return { packageJson, manifest, mcpConfig, skillMarkdown, readmeMarkdown };
}

export function validateAgentPluginState({
  packageJson,
  manifest,
  mcpConfig,
  skillMarkdown,
  readmeMarkdown
}) {
  const errors = [];
  const fail = (message) => errors.push(message);

  for (const key of Object.keys(manifest)) {
    if (!allowedManifestKeys.has(key)) {
      fail(`plugin.json contains unsupported Agent Plugins 1.0 field "${key}".`);
    }
  }
  for (const key of requiredManifestKeys) {
    if (!(key in manifest)) fail(`plugin.json is missing marketplace field "${key}".`);
  }

  if (manifest.$schema !== pluginSchema) {
    fail(`plugin.json must target ${pluginSchema}.`);
  }
  if (manifest.name !== 'xmemo') {
    fail('plugin.json name must be the lowercase marketplace name "xmemo".');
  }
  if (typeof manifest.name === 'string' && !isAgentPluginName(manifest.name)) {
    fail('plugin.json name must satisfy Agent Plugins lowercase, period, and hyphen rules.');
  }
  if (typeof manifest.version !== 'string' || !isSemver(manifest.version)) {
    fail('plugin.json version must be an exact semantic version.');
  }
  if (manifest.version !== packageJson.version) {
    fail(`plugin.json version ${manifest.version ?? 'missing'} must match @xmemo/client ${packageJson.version}.`);
  }
  if (!isNonEmptyString(manifest.description) || manifest.description.length > 500) {
    fail('plugin.json description must be a non-empty string of at most 500 characters.');
  }
  validateAuthor(manifest.author, fail);
  if (manifest.author?.name !== 'yonro' || manifest.author?.url !== 'https://github.com/yonro') {
    fail('plugin.json author must identify yonro at https://github.com/yonro.');
  }
  if (manifest.repository !== 'https://github.com/yonro/memory-os-cli') {
    fail('plugin.json repository must be https://github.com/yonro/memory-os-cli.');
  }
  if (manifest.homepage !== 'https://xmemo.dev/product/mcp') {
    fail('plugin.json homepage must be https://xmemo.dev/product/mcp.');
  }
  if (manifest.license !== packageJson.license) {
    fail(`plugin.json license must match package.json (${packageJson.license}).`);
  }
  validateKeywords(manifest.keywords, fail);

  const mcpKeys = Object.keys(mcpConfig);
  if (mcpKeys.length !== 2 || !mcpKeys.includes('$schema') || !mcpKeys.includes('mcpServers')) {
    fail('mcp.json must contain only the $schema and mcpServers top-level fields.');
  }
  if (mcpConfig.$schema !== mcpSchema) {
    fail(`mcp.json must target ${mcpSchema}.`);
  }
  const serverNames = Object.keys(mcpConfig.mcpServers ?? {});
  if (serverNames.length !== 1 || serverNames[0] !== 'xmemo') {
    fail('mcp.json must define exactly one MCP server named "xmemo".');
  }
  const server = mcpConfig.mcpServers?.xmemo;
  for (const key of Object.keys(server ?? {})) {
    if (!allowedRemoteServerKeys.has(key)) {
      fail(`mcp.json server field "${key}" is not allowed for the remote Streamable HTTP configuration.`);
    }
  }
  if (server?.type !== 'streamable-http') {
    fail('The xmemo MCP server must use the streamable-http transport.');
  }
  if (server?.url !== expectedMcpUrl) {
    fail(`mcp.json server URL must be ${expectedMcpUrl}.`);
  }
  validateRemoteHeaders(server?.headers, fail);
  const serializedMcp = JSON.stringify(mcpConfig);
  if (containsCredentialSyntax(serializedMcp)) {
    fail('mcp.json must not embed credential, token, API-key, or environment-secret syntax.');
  }

  const frontmatter = skillMarkdown.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!frontmatter) {
    fail('skills/xmemo/SKILL.md must contain YAML frontmatter.');
  } else {
    if (!/^name:\s*xmemo\s*$/m.test(frontmatter[1])) {
      fail('skills/xmemo/SKILL.md name must be "xmemo".');
    }
    if (!/^description:\s*\S.+$/m.test(frontmatter[1])) {
      fail('skills/xmemo/SKILL.md description must be a non-empty scalar.');
    }
  }
  if (!/OAuth/i.test(skillMarkdown) || !/Customize > Installed > XMemo > Sign in/.test(skillMarkdown)) {
    fail('skills/xmemo/SKILL.md must document the browser OAuth Sign in flow.');
  }
  if (!skillMarkdown.includes('xmemo-mcp') || !skillMarkdown.includes('XMEMO_KEY') ||
      !/optional local CLI\/headless alternative/i.test(skillMarkdown)) {
    fail('skills/xmemo/SKILL.md must document stdio and XMEMO_KEY only as an optional headless alternative.');
  }
  const requiredReadmeTerms = [
    packageJson.version,
    expectedMcpUrl,
    'streamable-http',
    'OAuth',
    'xmemo-mcp',
    'XMEMO_KEY',
    'plugins/xmemo',
    '<immutable-ref>',
    '<40-char-commit-sha>'
  ];
  if (requiredReadmeTerms.some((term) => !readmeMarkdown.includes(term))) {
    fail('README.md must document OAuth runtime, optional headless authentication, and Awesome Copilot submission fields.');
  }

  return errors;
}

export async function checkAgentPlugin(root = repositoryRoot) {
  const state = await loadAgentPluginState(root);
  return validateAgentPluginState(state);
}

function validateKeywords(keywords, fail) {
  if (!Array.isArray(keywords) || keywords.length === 0 || keywords.length > 10) {
    fail('plugin.json keywords must contain between one and ten discovery terms.');
    return;
  }
  if (new Set(keywords).size !== keywords.length) {
    fail('plugin.json keywords must be unique.');
  }
  for (const keyword of keywords) {
    if (typeof keyword !== 'string' || !/^[a-z0-9-]+$/.test(keyword) || keyword.length > 30) {
      fail(`plugin.json keyword "${String(keyword)}" must be lowercase and hyphenated with at most 30 characters.`);
    }
  }
}

function validateAuthor(author, fail) {
  if (!author || typeof author !== 'object' || Array.isArray(author)) {
    fail('plugin.json author must be an object.');
    return;
  }
  for (const field of Object.keys(author)) {
    if (!['name', 'email', 'url'].includes(field)) {
      fail(`plugin.json author.${field} is not allowed.`);
    } else if (typeof author[field] !== 'string') {
      fail(`plugin.json author.${field} must be a string.`);
    }
  }
  if (!isNonEmptyString(author.name)) fail('plugin.json author.name must be a non-empty string.');
  if (author.url !== undefined && !isHttpsUrl(author.url)) {
    fail('plugin.json author.url must be an HTTPS URL.');
  }
}

function validateRemoteHeaders(headers, fail) {
  if (!headers || typeof headers !== 'object' || Array.isArray(headers)) {
    fail('mcp.json must provide the non-secret Copilot attribution headers object.');
    return;
  }
  for (const [name, value] of Object.entries(headers)) {
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)) {
      fail(`mcp.json header "${name}" is not a valid HTTP header name.`);
    }
    const normalizedName = name.toLowerCase();
    if (credentialHeaderNames.has(normalizedName) ||
        /(authorization|api[-_]?key|token|secret|cookie|credential)/i.test(name)) {
      fail(`mcp.json header "${name}" must not contain credentials or secrets.`);
    }
    if (typeof value !== 'string' || /[\u0000-\u0008\u000A-\u001F\u007F]/.test(value)) {
      fail(`mcp.json header "${name}" must be a valid string header value.`);
    }
  }
  const entries = Object.entries(headers);
  if (entries.length !== 1 ||
      entries[0][0] !== expectedAttributionHeader ||
      entries[0][1] !== expectedAttributionValue) {
    fail(`mcp.json must contain only ${expectedAttributionHeader}: ${expectedAttributionValue}.`);
  }
}

function containsCredentialSyntax(value) {
  return /\bBearer\s+\S+/i.test(value) ||
    /\$\{[^}]*(?:token|secret|key|authorization)[^}]*\}/i.test(value) ||
    /["'](?:XMEMO_KEY|MEMORY_OS_API_KEY|MEMORY_OS_MCP_TOKEN|X-API-Key|Authorization)["']/i.test(value);
}

function isAgentPluginName(name) {
  return name.length <= 64 && /^(?!.*(?:--|\.\.))[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(name);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isHttpsUrl(value) {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
}

function isSemver(version) {
  return /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.test(version);
}

async function readJson(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (error) {
    throw new Error(`Cannot read ${path.relative(repositoryRoot, file)}: ${error.message}`, { cause: error });
  }
}

const isMain = process.argv[1] &&
  path.resolve(fileURLToPath(import.meta.url)).toLowerCase() === path.resolve(process.argv[1]).toLowerCase();

if (isMain) {
  const errors = await checkAgentPlugin();
  if (errors.length > 0) {
    for (const error of errors) console.error(`Agent plugin validation failed: ${error}`);
    process.exitCode = 1;
  } else {
    const { packageJson } = await loadAgentPluginState();
    console.log(`Agent Plugins 1.0 package is valid: xmemo@${packageJson.version}.`);
  }
}
