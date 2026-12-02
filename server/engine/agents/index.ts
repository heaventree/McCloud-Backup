import type { Agent } from './types';
import { wpPluginAgent } from './wp-plugin';

const agents: Record<string, Agent> = { 'wp-plugin': wpPluginAgent };

export function getAgent(name: string): Agent {
  const a = agents[name];
  if (!a) throw new Error(`Unknown agent "${name}"`);
  return a;
}
