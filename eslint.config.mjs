import { flatRecommended } from '@firebase/eslint-plugin-security-rules';

export default [
  {
    ignores: ['dist/**/*', 'node_modules/**/*'],
  },
  ...(Array.isArray(flatRecommended) ? flatRecommended : [flatRecommended]),
];
