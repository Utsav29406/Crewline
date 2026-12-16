import { end } from './db.js';
import { migrate } from './migrate.js';
import { resetDemo } from './demoReset.js';

// npm run demo:reset — rebuilds the demo company's sample data (the same job the nightly cron runs).
migrate()
  .then(() => resetDemo())
  .then((result) => console.log(result))
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(end);
