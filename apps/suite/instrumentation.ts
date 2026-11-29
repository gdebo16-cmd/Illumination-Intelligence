// Next.js runs register() once when the server starts. We use it to register every app's plugin, start Umbra's task scheduler,
// the timer that frees idle graphics cards (core/queue/gpu/idle.ts), and picks up Flicker runs a restart cut off (features/umbra/server/runs.ts).
export async function register() {
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    // First, before anything can ask for a tool: register what each app offers the others
    // (features/plugins.ts lists them; core/creators/plugin.ts is the contract).
    const { registerPlugins } = await import('./core/creators/plugin');
    const { PLUGINS } = await import('./features/plugins');
    registerPlugins(PLUGINS);
    const { startScheduler } = await import('./features/umbra/server/scheduler');
    startScheduler();
    const { startIdleUnloader } = await import('./core/queue/gpu/idle');
    startIdleUnloader();
    // Flicker replies that were in progress when the last server stopped carry on from where they
    // were (features/umbra/server/runs.ts). Checked a few times: a run is only picked up once its old heartbeat
    // has gone quiet, and the old server may have stopped only seconds ago.
    for (const delay of [5_000, 25_000, 70_000]) {
      setTimeout(() => {
        import('./features/umbra/server/runs')
          .then(({ resumeOrphanedRuns }) => {
            const resumed = resumeOrphanedRuns();
            if (resumed) console.log(`[umbra-runs] picked up ${resumed} run(s) after a restart`);
          })
          .catch((err) => console.error('[umbra-runs] could not check for runs to pick up', (err as Error)?.message));
      }, delay).unref?.();
    }
  }
}
