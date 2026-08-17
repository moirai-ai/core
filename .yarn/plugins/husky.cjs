/**
 * Yarn Berry does not run the root `prepare`/`postinstall` lifecycle scripts, so
 * this initializes husky's git hooks after every `yarn install`.
 */
module.exports = {
  name: 'husky',
  factory: (require) => {
    const { execSync } = require('child_process');

    return {
      hooks: {
        afterAllInstalled() {
          execSync('yarn husky', { stdio: 'inherit' });
        },
      },
    };
  },
};
