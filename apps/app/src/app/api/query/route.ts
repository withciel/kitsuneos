import type { QueryRequest } from '@kitsuneos/core';
import { NextResponse } from 'next/server';
import { engine } from '@/lib/engine';
import { jsonError } from '@/lib/http-error';
import { resolveRequestAuth } from '@/lib/request-auth';

export async function POST(request: Request) {
  try {
    const ctx = await resolveRequestAuth(request);
    const body = (await request.json()) as QueryRequest;
    const rows = await engine.query(ctx.workspaceId, ctx.principalId, body);
    return NextResponse.json({ rows });
  } catch (error) {
    return jsonError(error);
  }
}
