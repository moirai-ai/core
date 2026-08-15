import { configure, configs } from 'eslint-config-woofmeow';

export default configure(
  configs.typescript,
  configs.json,

  {
    ignores: ['build', 'dist', 'coverage', '.cache', 'node_modules', '.yarn', '.husky'],
  },

  {
    rules: {
      '@typescript-eslint/member-ordering': [
        'error',
        {
          default: [
            'public-static-field',
            '#private-static-field',
            'public-instance-field',
            '#private-instance-field',
            'constructor',
            'public-static-method',
            'public-instance-method',
            '#private-instance-method',
            '#private-static-method',
          ],
        },
      ],
    },
  },
);
