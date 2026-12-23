import { KitsuneError } from '@kitsuneos/core';
import { NextResponse } from 'next/server';
import { engine } from '@/lib/engine';
import { jsonError } from '@/lib/http-error';
import { requireWorkspace } from '@/lib/require-workspace';

const PRIVATE_HEADERS = { 'Cache-Control': 'no-store' };

export async function POST(request: Request) {
  try {
    const ctx = await requireWorkspace();
    const body = (await request.json()) as { workspaceId?: string };
    if (!body.workspaceId || typeof body.workspaceId !== 'string') {
      throw new KitsuneError('workspaceId is required', 'validation');
    }
    const membership = await engine.switchActiveWorkspace({
      userId: ctx.userId,
      workspaceId: body.workspaceId,
    });
    return NextResponse.json(
      {
        workspaceId: membership.workspaceId,
        workspaceName: membership.workspaceName,
        role: membership.role,
        principalId: membership.principalId,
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
