import { z } from 'zod';

const keyName = z.string().refine(k => /^[a-zA-Z0-9]$/.test(k) || ['Enter','Tab','Escape','Backspace','Delete','Left','Up','Right','Down','Home','End','Control','Shift','Alt'].includes(k), 'Unsupported key');
export const desktopSchema = z.object({
  action: z.enum(['open','screenshot','move','click','double_click','right_click','type','key','scroll','drag','wait','close','stop','list_monitors','select_monitor','elements','click_mark']),
  monitor: z.number().int().nonnegative().optional(),
  toMonitor: z.number().int().nonnegative().optional(),
  x: z.number().finite().nonnegative().optional(), y: z.number().finite().nonnegative().optional(),
  toX: z.number().finite().nonnegative().optional(), toY: z.number().finite().nonnegative().optional(),
  text: z.string().max(1000).optional(), keys: z.array(keyName).min(1).max(4).optional(),
  dx: z.number().finite().min(-2000).max(2000).optional(), dy: z.number().finite().min(-2000).max(2000).optional(),
  ms: z.number().int().min(0).max(5000).optional(),
  window: z.string().max(200).refine(s => s.trim().length > 0, 'window must not be empty').optional(),
  marks: z.boolean().optional(),
  mark: z.number().int().positive().optional(),
}).superRefine((a, ctx) => {
  const required: string[] = ['move','click','double_click','right_click','drag'].includes(a.action) ? ['x','y'] : [];
  if (a.action === 'drag') required.push('toX','toY');
  if (a.action === 'select_monitor') required.push('monitor');
  if (a.action === 'click_mark') required.push('mark');
  if (a.toMonitor !== undefined && a.action !== 'drag') ctx.addIssue({ code: 'custom', path: ['toMonitor'], message: 'toMonitor is only valid for drag' });
  if (a.mark !== undefined && a.action !== 'click_mark') ctx.addIssue({ code: 'custom', path: ['mark'], message: 'mark is only valid for click_mark' });
  if (a.window !== undefined && a.action !== 'elements') ctx.addIssue({ code: 'custom', path: ['window'], message: 'window is only valid for elements' });
  if (a.marks !== undefined && a.action !== 'screenshot' && a.action !== 'elements') ctx.addIssue({ code: 'custom', path: ['marks'], message: 'marks is only valid for screenshot and elements' });
  if (a.action === 'type') required.push('text');
  if (a.action === 'key') required.push('keys');
  if (a.action === 'scroll' && a.dx === undefined && a.dy === undefined) required.push('dy');
  for (const field of required) if (a[field as keyof typeof a] === undefined) ctx.addIssue({ code: 'custom', path: [field], message: `${a.action} requires ${field}` });
});
