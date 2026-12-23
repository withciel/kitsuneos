import { KitsuneError } from '@kitsuneos/core';
import { createAdditionalWorkspaceForUser } from '@kitsuneos/provisioning';
import { NextResponse } from 'next/server';
import { engine } from '@/lib/engine';
import { jsonError } from '@/lib/http-error';
import { requireWorkspace } from '@/lib/require-workspace';

const PRIVATE_HEADERS = { 'Cache-Control': 'no-store' };

export async function GET() {
  try {
    const ctx = await requireWorkspace();
    const memberships = await engine.listUserMemberships(ctx.userId);
    const active = memberships.find((m) => m.workspaceId === ctx.workspaceId);
    return NextResponse.json(
      {
        activeWorkspaceId: ctx.workspaceId,
        activeWorkspaceName: active?.workspaceName ?? null,
        role: ctx.role,
        memberships: memberships.map((m) => ({
          workspaceId: m.workspaceId,
          workspaceName: m.workspaceName,
          role: m.role,
          principalId: m.principalId,
          active: m.workspaceId === ctx.workspaceId,
        })),
      },
      { headers: PRIVATE_HEADERS },
    );
  } catch (error) {
    const response = jsonError(error);
    for (const [name, value] of Object.entries(PRIVATE_HEADERS)) {
      response.headers.set(name, value);
    }
    return response;
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await requireWorkspace();
    const body = (await request.json().catch(() => ({}))) as {
      name?: string;
      activate?: boolean;
    };
    const email = await engine.getUserEmail(ctx.userId);
    if (!email) {
      throw new KitsuneError('User email missing', 'internal');
    }
    const created = await createAdditionalWorkspaceForUser(engine, {
      userId: ctx.userId,
      email,
      name: body.name,
      activate: body.activate !== false,
    });
    return NextResponse.json(
      {
        workspaceId: created.workspaceId,
        workspaceName: created.workspaceName,
        principalId: created.principalId,
        activated: body.activate !== false,
      },
      { status: 201, headers: PRIVATE_HEADERS },
    );
  } catch (error) {
    const response = jsonError(error);
    for (const [name, value] of Object.entries(PRIVATE_HEADERS)) {
      response.headers.set(name, value);
    }
    return response;
  }
}
