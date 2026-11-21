import { createHash } from 'node:crypto';
import { z } from 'zod';
import { desktopSchema } from './desktop-schema.js';

export function frameSha256(image: string): string {
  return createHash('sha256').update(Buffer.from(image, 'base64')).digest('hex');
}

const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const desktopBlockSchema = z.object({
  monitor: z.number().int().nonnegative(),
  beforeSha256: hash,
  steps: z.array(z.object({
    command: desktopSchema.refine(a => ['click', 'double_click', 'right_click', 'move', 'type', 'key', 'scroll', 'wait'].includes(a.action), 'Unsupported block action'),
    expect: z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('frame_changed') }),
      z.object({ kind: z.literal('frame_unchanged') }),
      z.object({ kind: z.literal('frame_sha256'), sha256: hash }),
    ]),
  })).min(1).max(5),
}).superRefine((block, ctx) => {
  block.steps.forEach((step, index) => {
    if (step.command.monitor !== undefined && step.command.monitor !== block.monitor) {
      ctx.addIssue({ code: 'custom', path: ['steps', index, 'command', 'monitor'], message: 'All actions must use the block monitor' });
    }
  });
});

type FrameReply = { ok: boolean; image?: string; monitor?: unknown; [key: string]: unknown };

/** Keeps each backend action/audit intact while returning one final image to the harness. */
export async function executeDesktopBlock(
  input: z.infer<typeof desktopBlockSchema>,
  execute: (command: unknown) => Promise<FrameReply>,
) {
  const block = desktopBlockSchema.parse(input);
  let completed = 0;
  let attempted = 0;
  let last: FrameReply | undefined;
  let expected = block.beforeSha256;
  const hashes: string[] = [];
  try {
    for (const step of block.steps) {
      last = await execute({ action: 'screenshot', monitor: block.monitor });
      if (!last.ok || !last.image || last.monitor !== block.monitor) throw new Error('Missing frame from requested monitor');
      if (frameSha256(last.image) !== expected) throw new Error('Screen changed before action');
      attempted++;
      last = await execute({ ...step.command, monitor: block.monitor });
      if (!last.ok || !last.image || last.monitor !== block.monitor) throw new Error('Missing frame after action');
      const actual = frameSha256(last.image);
      const matches = step.expect.kind === 'frame_sha256'
        ? actual === step.expect.sha256
        : (actual !== expected) === (step.expect.kind === 'frame_changed');
      if (!matches) throw new Error('Frame postcondition failed; observe before retrying');
      expected = actual;
      hashes.push(actual);
      completed++;
    }
    return { ok: true, completed, attempted, hashes, last };
  } catch (error) {
    return { ok: false, completed, attempted, hashes, error: (error as Error).message, last };
  }
}
