import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// A pretend WebGPU: counts devices made and destroyed.
function fakeGpu() {
  const made = [];
  const adapter = () => ({
    info: { vendor: 'test', description: 'Test GPU' },
    limits: { maxTextureDimension2D: 8192, maxBufferSize: 1 << 28, maxStorageBufferBindingSize: 1 << 27 },
    requestDevice: async () => {
      let lose;
      const d = {
        lost: new Promise((r) => { lose = r; }),
        destroyed: false,
        destroy() { this.destroyed = true; lose({ reason: 'destroyed' }); },
        createCommandEncoder: () => ({ beginRenderPass: () => ({ end() {} }), finish: () => ({}) }),
        queue: { submit() {}, onSubmittedWorkDone: async () => {} },
      };
      made.push(d);
      return d;
    },
  });
  vi.stubGlobal('navigator', { gpu: { requestAdapter: async () => adapter(), getPreferredCanvasFormat: () => 'bgra8unorm' } });
  vi.stubGlobal('OffscreenCanvas', class { getContext() { return { configure() {}, unconfigure() {}, getCurrentTexture: () => ({ createView: () => ({}) }) }; } });
  vi.stubGlobal('GPUTextureUsage', { RENDER_ATTACHMENT: 16, COPY_DST: 2 });
  return made;
}

describe('engine device lifetime', () => {
  let made, E;
  beforeEach(async () => {
    vi.useFakeTimers();
    vi.resetModules();
    made = fakeGpu();
    E = await import('./engine.js');
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('makes no device at start, only when a photo needs one', async () => {
    await E.initEngine();
    expect(made.length).toBe(0);
    expect(E.engineKind()).toBe('webgpu');
    expect(E.engineInfo().adapter.description).toBe('Test GPU');
    const g = await E.ensureEngine();
    expect(made.length).toBe(1);
    expect(E.gpuDevice()).toBe(g.device);
    await E.ensureEngine();
    expect(made.length).toBe(1);
  });

  it('gives the device back a while after the last renderer, and makes a new one when asked', async () => {
    await E.initEngine();
    await E.ensureEngine();
    E.engineUse(1);
    E.engineUse(-1);
    E.engineUse(1); // back before the wait is over: kept
    await vi.advanceTimersByTimeAsync(120e3);
    expect(made[0].destroyed).toBe(false);
    E.engineUse(-1);
    await vi.advanceTimersByTimeAsync(120e3);
    expect(made[0].destroyed).toBe(true);
    expect(E.gpuDevice()).toBe(null);
    expect(E.engineKind()).toBe('webgpu'); // a release isn't a failure
    await E.ensureEngine();
    expect(made.length).toBe(2);
    expect(E.engineRestoring()).toBe(false);
  });
});
