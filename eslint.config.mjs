import { configure, configs } from 'eslint-config-woofmeow';

export default configure(
  configs.typescript,
  configs.json,

  {
    ignores: ['build', 'dist', 'coverage', '.cache', 'node_modules', '.yarn', '.husky'],
  },
);
