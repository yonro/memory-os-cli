import {
  SCRIPT_COMMAND,
  EXIT_CODE,
  exitCodeForHttpStatus,
  exitCodeForErrorCode,
  exitCodeForError,
  REST_ROUTES,
} from '../lib/core.mjs';

import {
  makeHttpRequest,
  parseJsonResponse,
  extractRequestId,
  extractId,
  extractList,
  apiErrorMessage,
  resolveRestFailure,
  safeJson,
  sanitizeTerminalText,
  formatMemoryContent,
  describeError,
} from '../lib/api.mjs';

import {
  printAuthErrorHint,
} from '../lib/auth-hint.mjs';

import {
  checkUpdate,
} from '../lib/update-check.mjs';

function discoveryString(value) {
  if (typeof value !== 'string') return null;
  const sanitized = sanitizeTerminalText(value).trim();
  return sanitized ? sanitized.slice(0, 200) : null;
}

function discoveryStringList(value, maxItems = 24) {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item) => typeof item === 'string')
    .map(discoveryString)
    .filter(Boolean)
    .slice(0, maxItems);
}

function summarizeDoctorDiscovery(discovery, discoveryUrl) {
  const standalone = discovery?.standalone_skill ?? discovery?.integrations?.standalone_skill ?? {};
  return {
    status: 'available',
    url: discoveryUrl,
    schemaVersion: discoveryString(discovery?.schema_version),
    protocol: discoveryString(discovery?.protocol),
    service: discoveryString(discovery?.service),
    serviceVersion: discoveryString(discovery?.service_version),
    mcpUrl: discoveryString(discovery?.mcp_url),
    supportedClients: discoveryStringList(discovery?.supported_clients),
    standaloneSkill: {
      status: discoveryString(standalone.status),
      runtimeModel: discoveryString(standalone.runtime_model),
      packageVersion: discoveryString(standalone.package?.version),
      operations: discoveryStringList(standalone.operations),
      defaultScopes: discoveryStringList(standalone.auth?.default_scopes),
    },
  };
}

function discoveryFailureCode(error) {
  const message = String(error?.message ?? '').toLowerCase();
  if (message.includes('timed out')) return 'timeout';
  if (message.includes('non-json')) return 'invalid_response';
  return 'request_failed';
}

async function fetchDoctorDiscovery(baseUrl, timeoutMs) {
  const discoveryUrl = new URL(REST_ROUTES.agentDiscovery, baseUrl).toString();

  const attempt = async () => {
    const res = await makeHttpRequest(baseUrl, REST_ROUTES.agentDiscovery, 'GET', null, {}, timeoutMs);
    if (res.statusCode < 200 || res.statusCode >= 300) {
      return {
        status: 'unavailable',
        url: discoveryUrl,
        errorCode: 'http_error',
        httpStatus: res.statusCode ?? null,
        errorDetail: discoveryString(`HTTP ${res.statusCode}`),
      };
    }
    return summarizeDoctorDiscovery(parseJsonResponse(res, 'Doctor discovery'), discoveryUrl);
  };

  try {
    return await attempt();
  } catch (error) {
    try {
      await new Promise((resolve) => setTimeout(resolve, 500));
      return await attempt();
    } catch (retryError) {
      const finalError = retryError || error;
      return {
        status: 'unavailable',
        url: discoveryUrl,
        errorCode: discoveryFailureCode(finalError),
        errorDetail: discoveryString(describeError(finalError)),
      };
    }
  }
}

function doctorNextAction({ credential, anonymous }) {
  if (!anonymous && !credential) {
    return {
      command: `${SCRIPT_COMMAND} login --allow-plaintext`,
      reason: 'Sign in before using account-scoped memory operations.',
    };
  }
  return {
    command: `${SCRIPT_COMMAND} auth status --verify`,
    reason: 'Verify the credential separately when an authenticated follow-up is needed.',
  };
}

function withDoctorDiagnostics(data, discovery, nextAction) {
  const report = data && typeof data === 'object' && !Array.isArray(data)
    ? { ...data }
    : { ok: true, result: data };
  return {
    ...report,
    clientDiagnostics: {
      discovery,
      nextAction,
    },
  };
}

export async function handleOps(ctx) {
  const { command, options, flags, credential, token } = ctx;

  // Doctor can be anonymous
  if (command === 'doctor' && !token) {
    try {
      const discovery = options.json
        ? await fetchDoctorDiscovery(options.baseUrl, options.timeoutMs)
        : null;
      const res = await makeHttpRequest(options.baseUrl, REST_ROUTES.skillOperations, 'POST', {
        operation: 'doctor',
        arguments: {}
      }, {}, options.timeoutMs);
      const data = parseJsonResponse(res, 'Doctor health check');
      if (res.statusCode < 200 || res.statusCode >= 300 || data.ok === false) {
        const resolved = resolveRestFailure(data, res.statusCode, res.headers, safeJson(data));
        const reqId = extractRequestId(data);
        const reqSuffix = reqId ? ` (request_id: ${reqId})` : '';
        console.error(`Doctor health check failed: ${resolved.message}${reqSuffix}`);
        process.exit(resolved.exitCode);
      }
      if (options.json) {
        await checkUpdate(ctx);
        console.log(safeJson(withDoctorDiagnostics(data, discovery, doctorNextAction({
          credential,
          anonymous: options.anonymous,
        }))));
      } else {
        const authentication = options.anonymous
          ? 'Not checked (anonymous mode)'
          : 'Missing/Unauthenticated';
        const nextStep = options.anonymous
          ? ''
          : `\nNext: ${SCRIPT_COMMAND} login --allow-plaintext`;
        console.log(`XMemo Service Status: OK\nAuthentication: ${authentication}${nextStep}`);
        await checkUpdate(ctx);
      }
      process.exit(EXIT_CODE.SUCCESS);
    } catch (e) {
      console.error('Doctor health check failed:', describeError(e));
      process.exit(exitCodeForError(e));
    }
  }

  // Normalize commands for operations mapping
  let opName = command;
  if ((command === 'expense-delete' || command === 'ledger-delete') && !flags.confirm) {
    const msg = `Confirmation required to delete ledger transaction '${flags.id}'. Pass --confirm to proceed.`;
    if (options.json) console.log(safeJson({ ok: false, error: { code: 'confirmation_required', message: msg, target_id: flags.id } }));
    else console.error(`Error: ${msg}\nTarget: ${sanitizeTerminalText(flags.id)}`);
    process.exit(EXIT_CODE.USER_ERROR);
  }
  if (command === 'save-state' || command === 'state-save') opName = 'state-save';
  if (command === 'restore-state' || command === 'state-restore') opName = 'state-restore';
  if (command === 'expense-delete' || command === 'ledger-delete') opName = 'expense-delete';
  let opArgs = opName === 'expense-delete' ? { id: flags.id } : flags;
  if (opName === 'update' && (flags['memory-type'] !== undefined || flags.memory_type !== undefined)) {
    const { 'memory-type': dashedType, ...restFlags } = flags;
    opArgs = { ...restFlags, memory_type: String(dashedType !== undefined ? dashedType : flags.memory_type).trim() };
  }

  try {
    const discovery = command === 'doctor' && options.json
      ? await fetchDoctorDiscovery(options.baseUrl, options.timeoutMs)
      : null;
    // Dispatches operation query to XMemo API over HTTPS with Bearer authorization.
    const res = await makeHttpRequest(options.baseUrl, REST_ROUTES.skillOperations, 'POST', {
      operation: opName,
      arguments: opArgs,
    }, {
      'Authorization': `Bearer ${token}`
    }, options.timeoutMs);

    const data = parseJsonResponse(res, `${opName} request`);
    const isDoctorAuthInvalid = opName === 'doctor' && data.result?.auth_valid === false;
    const succeeded = res.statusCode >= 200 && res.statusCode < 300 && data.ok !== false && !isDoctorAuthInvalid;
    const resolvedFailure = !succeeded && !isDoctorAuthInvalid
      ? resolveRestFailure(data, res.statusCode, res.headers)
      : null;
    if (options.json) {
      let output;
      if (opName === 'doctor') {
        output = withDoctorDiagnostics(data, discovery, doctorNextAction({ credential, anonymous: false }));
      } else if (resolvedFailure && (!data || typeof data !== 'object' || !data.error || typeof data.error !== 'object')) {
        const reqId = extractRequestId(data);
        const errorObj = { code: resolvedFailure.code, message: resolvedFailure.message };
        if (reqId) errorObj.request_id = reqId;
        output = { ...(data && typeof data === 'object' && !Array.isArray(data) ? data : {}), ok: false, error: errorObj };
      } else {
        output = data;
      }
      if (succeeded && opName === 'doctor') {
        await checkUpdate(ctx);
      }
      console.log(safeJson(output));
      if (succeeded) {
        process.exit(EXIT_CODE.SUCCESS);
      }
      const failureExitCode = isDoctorAuthInvalid
        ? EXIT_CODE.AUTH_ERROR
        : (resolvedFailure?.exitCode ?? exitCodeForHttpStatus(res.statusCode));
      process.exit(failureExitCode);
    }

    if (!succeeded) {
      const reqId = extractRequestId(data);
      const reqSuffix = reqId ? ` (request_id: ${reqId})` : '';
      const errCode = isDoctorAuthInvalid
        ? (data.error?.code || `HTTP ${res.statusCode}`)
        : resolvedFailure.code;
      const errMsg = isDoctorAuthInvalid
        ? apiErrorMessage(data)
        : resolvedFailure.message;
      const failureExitCode = isDoctorAuthInvalid
        ? EXIT_CODE.AUTH_ERROR
        : resolvedFailure.exitCode;
      console.error(`Error: ${errMsg} (Code: ${errCode})${reqSuffix}`);
      if (failureExitCode === EXIT_CODE.AUTH_ERROR && (!options || !options.json)) {
        printAuthErrorHint(credential);
      }
      process.exit(failureExitCode);
    }

    if (opName === 'doctor') {
      const isValid = !!data.result?.auth_valid;
      if (isValid) {
        console.log(`XMemo Service Status: OK\nAuthentication: Valid\nScopes: ${extractList(data.result?.scopes).join(', ')}`);
      } else {
        console.log(`XMemo Service Status: OK\nAuthentication: Invalid`);
        process.exit(EXIT_CODE.AUTH_ERROR);
      }
    } else if (opName === 'todo-list') {
      const todos = extractList(data.result);
      if (todos.length === 0) {
        console.log('No TODOs found.');
      } else {
        todos.forEach((todo) => {
          console.log(`- [${todo?.status === 'done' ? 'x' : ' '}] ${sanitizeTerminalText(todo?.content || '')} (ID: ${sanitizeTerminalText(todo?.id || todo?.memory_id || '(unknown)')})`);
        });
      }
    } else if (opName === 'state-restore') {
      const state = data.result;
      if (!state || typeof state !== 'object') {
        console.log('No saved working state found for the requested key.');
      } else {
        const stateKey = state.state_key || flags.key || flags.state_key || '(unknown)';
        const content = state.content === undefined || state.content === null || state.content === ''
          ? '(empty)'
          : state.content;
        console.log(`Working State restored:\nKey: ${sanitizeTerminalText(stateKey)}\nContent: ${formatMemoryContent(content, false)}`);
      }
    } else if (opName === 'expense-add') {
      console.log(`✅ Expense recorded.\nID: ${sanitizeTerminalText(extractId(data.result))}`);
    } else if (opName === 'expense-delete') {
      const id = data.result?.transaction_id || flags.id || extractId(data.result);
      console.log(`✅ Expense deleted.\nID: ${sanitizeTerminalText(id)}`);
    } else if (opName === 'todo-add') {
      const id = extractId(data.result);
      console.log(`✅ TODO added.${id ? `\nID: ${sanitizeTerminalText(id)}` : ''}`);
    } else if (opName === 'todo-done') {
      const id = flags.id || flags.todo_id || extractId(data.result);
      console.log(`✅ TODO completed.${id ? `\nID: ${sanitizeTerminalText(id)}` : ''}`);
    } else {
      console.log(`✅ Operation succeeded.`);
    }
    process.exit(EXIT_CODE.SUCCESS);
  } catch (e) {
    console.error('Request failed:', describeError(e));
    process.exit(exitCodeForError(e));
  }
}
