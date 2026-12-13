import * as migration_20261213_075402_initial from './20261213_075402_initial';

export const migrations = [
  {
    up: migration_20261213_075402_initial.up,
    down: migration_20261213_075402_initial.down,
    name: '20261213_075402_initial'
  },
];
