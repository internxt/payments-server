/* eslint-disable no-undef */

if (!(process.env.npm_config_user_agent || '').startsWith('npm/')) {
  console.error('\x1b[31m%s\x1b[0m', '✖ This project requires npm as the package manager.');
  console.error('\x1b[31m%s\x1b[0m', '  Please use: npm install');
  process.exit(1);
}
