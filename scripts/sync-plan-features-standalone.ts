/** Alias histórico: comparte catálogo, dry-run y guardas del sincronizador principal. */
import { main } from './sync-plan-features';

if (require.main === module) {
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
}
