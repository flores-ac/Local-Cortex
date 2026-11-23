#!/usr/bin/env node

/**
 * Local Cortex CLI.
 *
 * Direct mode (used by git hooks):
 *   local-cortex add_commit_separator --branchName=... --projectName=... --commitHash=... --commitMessage=...
 *
 * Other MCP tools are not implemented in process CLI mode — use the MCP server
 * (node index.js) from Cursor / Claude Code / any MCP client.
 */

import { exec } from 'child_process';
import readline from 'readline';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const INDEX_JS = path.join(__dirname, 'index.js');

const CLI_SUPPORTED = new Set(['add_commit_separator']);

async function main() {
  const args = process.argv.slice(2);

  if (args.length > 0) {
    const toolName = args[0];
    const toolArgs = args.slice(1);

    if (!CLI_SUPPORTED.has(toolName)) {
      console.error(
        `CLI mode only supports: ${[...CLI_SUPPORTED].join(', ')}.\n` +
          `Use the Local Cortex MCP server for other tools (node index.js).`,
      );
      process.exit(1);
    }

    const formattedArgs = toolArgs
      .map((arg) => {
        if (arg.startsWith('--') && arg.includes('=')) {
          const [param, value] = arg.slice(2).split('=');
          return `--${param}="${value}"`;
        }
        if (!arg.startsWith('--')) {
          return `"${arg}"`;
        }
        return arg;
      })
      .join(' ');

    exec(`node "${INDEX_JS}" ${toolName} ${formattedArgs}`, (error, stdout, stderr) => {
      if (error) {
        console.error(`Error: ${error.message}`);
        process.exit(1);
      }
      if (stderr) console.error(stderr);
      if (stdout) console.log(stdout);
      process.exit(0);
    });
    return;
  }

  await launchInteractiveCLI();
}

async function launchInteractiveCLI() {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  const prompt = (q) =>
    new Promise((resolve) => {
      rl.question(q, (answer) => resolve(answer.trim()));
    });

  const getCurrentBranch = () =>
    new Promise((resolve) => {
      exec('git branch --show-current', (error, stdout) => {
        if (error) {
          console.warn('Warning: Not in a git repository. Using "main".');
          resolve('main');
        } else {
          resolve(stdout.trim() || 'main');
        }
      });
    });

  const getProjectName = () => path.basename(process.cwd()) || 'default-project';

  console.log('\n=== Local Cortex CLI ===');
  console.log('Most tools run via MCP (node index.js).');
  console.log('This CLI supports add_commit_separator (git hooks).\n');
  console.log('1. Add commit separator');
  console.log('0. Exit');

  const choice = await prompt('\nSelect an option: ');

  if (choice === '0' || choice === '') {
    console.log('Exiting Local Cortex CLI.');
    rl.close();
    return;
  }

  if (choice !== '1') {
    console.log('Invalid option. Only 1 (add commit separator) or 0 (exit).');
    rl.close();
    process.exit(1);
  }

  const branchName = (await prompt(`Branch name [${await getCurrentBranch()}]: `)) || (await getCurrentBranch());
  const projectName = (await prompt(`Project name [${getProjectName()}]: `)) || getProjectName();
  const commitHash = await prompt('Commit hash: ');
  const commitMessage = await prompt('Commit message: ');

  if (!commitHash || !commitMessage) {
    console.error('commitHash and commitMessage are required.');
    rl.close();
    process.exit(1);
  }

  rl.close();

  const cmd =
    `node "${INDEX_JS}" add_commit_separator ` +
    `--branchName="${branchName}" --projectName="${projectName}" ` +
    `--commitHash="${commitHash}" --commitMessage="${commitMessage}"`;

  exec(cmd, (error, stdout, stderr) => {
    if (error) {
      console.error(`Error: ${error.message}`);
      process.exit(1);
    }
    if (stderr) console.error(stderr);
    if (stdout) console.log(stdout);
  });
}

main();
