import os from 'os';
import readline from 'readline/promises';
import { EXIT_CODE, TunnelCliError } from './cli-errors.js';
import { isJsonMode, printJson } from '../cli-output.js';
import { createUiTotp } from '../../server/lib/ui-auth/ui-totp.js';

const TOTP_ACTIONS = ['status', 'setup', 'disable'];
const SETUP_ATTEMPTS = 3;

const defaultPrompt = async (question) => {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim();
  } finally {
    rl.close();
  }
};

const defaultPrintQr = async (text) => {
  const qrcode = await import('qrcode-terminal');
  qrcode.default.generate(text, { small: true });
};

/**
 * `openchamber auth totp <status|setup|disable>` works on the server's data
 * directory directly: shell access to the machine already owns the server, so
 * this is also the way back in after losing the phone and the recovery codes.
 * A running server picks the change up on its next sign-in.
 */
async function authCommand(options, target, action = 'status', dependencies = {}) {
  if (target !== 'totp') {
    throw new TunnelCliError("Unknown auth subcommand. Use 'openchamber auth totp <status|setup|disable>'.", EXIT_CODE.USAGE_ERROR);
  }
  const normalized = typeof action === 'string' ? action.trim().toLowerCase() : 'status';
  if (!TOTP_ACTIONS.includes(normalized)) {
    throw new TunnelCliError(`Unknown auth totp action '${action}'. Use status, setup or disable.`, EXIT_CODE.USAGE_ERROR);
  }

  const totp = (dependencies.createUiTotp || createUiTotp)();
  const prompt = dependencies.prompt || defaultPrompt;
  const printQr = dependencies.printQr || defaultPrintQr;
  const log = dependencies.log || console.log;

  if (normalized === 'disable') {
    totp.disable();
    if (isJsonMode(options)) {
      printJson({ action: 'disable', enabled: false });
      return;
    }
    log('Two-factor authentication is off. The UI password alone signs in again.');
    return;
  }

  if (normalized === 'status') {
    const status = totp.getStatus();
    if (isJsonMode(options)) {
      printJson({ action: 'status', ...status });
      return;
    }
    log(status.enabled
      ? `Two-factor authentication is on (recovery codes left: ${status.recoveryCodesRemaining}).`
      : 'Two-factor authentication is off.');
    return;
  }

  if (totp.isEnabled()) {
    throw new TunnelCliError("Two-factor authentication is already on. Run 'openchamber auth totp disable' first.", EXIT_CODE.USAGE_ERROR);
  }

  const setup = totp.beginSetup({ account: os.hostname() });
  log('Scan this QR code with Google Authenticator or another authenticator app:\n');
  await printQr(setup.otpauthUrl);
  log(`\nOr enter this key by hand: ${setup.secret.match(/.{1,4}/g).join(' ')}\n`);

  for (let attempt = 1; attempt <= SETUP_ATTEMPTS; attempt += 1) {
    const recoveryCodes = totp.finishSetup(setup.setupId, await prompt('6-digit code from the app: '));
    if (recoveryCodes) {
      log('\nTwo-factor authentication is on. Save these recovery codes; each works once and they are not shown again:\n');
      log(recoveryCodes.map((code) => `  ${code}`).join('\n'));
      log('\nBrowser sessions from before sign in again with password and code. Paired devices stay signed in.');
      return;
    }
    log('That code did not match. Check the phone clock and try again.');
  }
  throw new TunnelCliError('Two-factor authentication was not turned on.', EXIT_CODE.GENERAL_ERROR);
}

export { authCommand };
