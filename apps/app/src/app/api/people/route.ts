// workspace-lint: ignore — workspace from requireWorkspace.

import type { WorkspaceRole } from '@kitsuneos/core';
import { invitePersonViaWorkOS } from '@kitsuneos/provisioning';
import { NextResponse } from 'next/server';
import { engine } from '@/lib/engine';
import { jsonError } from '@/lib/http-error';
import {
  requireWorkspace,
  requireWorkspaceAdmin,
} from '@/lib/require-workspace';

export async function GET() {
  try {
    const ctx = await requireWorkspace();
    requireWorkspaceAdmin(ctx);
    const people = await engine.listWorkspaceMemberships(ctx.workspaceId);
    const workosOrganizationId = await engine.getWorkspaceWorkosOrganizationId(
      ctx.workspaceId,
    );
    return NextResponse.json({
      people,
      workosOrganizationId,
      workosManaged: Boolean(workosOrganizationId),
    });
  } catch (error) {
    return jsonError(error);
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await requireWorkspace();
    requireWorkspaceAdmin(ctx);
    const body = (await request.json()) as {
      email?: string;
      role?: WorkspaceRole;
      displayName?: string;
    };
    if (!body.email?.trim()) {
      return NextResponse.json({ error: 'Email is required' }, { status: 400 });
    }
    const role: 'admin' | 'member' = body.role === 'admin' ? 'admin' : 'member';
    const result = await invitePersonViaWorkOS(engine, {
      workspaceId: ctx.workspaceId,
      actorUserId: ctx.userId,
      email: body.email,
      role,
      displayName: body.displayName,
    });
    return NextResponse.json(result);
  } catch (error) {
    return jsonError(error);
  }
}
