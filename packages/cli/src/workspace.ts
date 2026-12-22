import { DEMO } from './demo.js';

export interface CliWorkspace {
  workspaceId: string;
  principalId: string;
}

export function resolveCliWorkspace(): CliWorkspace {
  const workspaceId = process.env.KITSUNE_WORKSPACE_ID;
  const principalId = process.env.KITSUNE_PRINCIPAL_ID;
  if (Boolean(workspaceId) !== Boolean(principalId)) {
    throw new Error(
      'Set both KITSUNE_WORKSPACE_ID and KITSUNE_PRINCIPAL_ID, or neither (demo defaults).',
    );
  }
  return {
    workspaceId: workspaceId || DEMO.workspaceId,
    principalId: principalId || DEMO.ownerId,
  };
}
