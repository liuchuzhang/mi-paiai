// Applied only to the integration test's child processes.
export async function resolve(spec, ctx, next) {
  if (spec === '@mi-gpt/miot' || spec === '@mi-gpt/next') {
    return { shortCircuit: true, url: new URL('./panel-fake.mjs', import.meta.url).href };
  }
  return next(spec, ctx);
}
