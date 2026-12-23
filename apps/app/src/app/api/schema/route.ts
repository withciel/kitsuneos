import { NextResponse } from 'next/server';
import { engine } from '@/lib/engine';
import { jsonError } from '@/lib/http-error';
import { resolveRequestAuth } from '@/lib/request-auth';

export async function GET(request: Request) {
  try {
    const ctx = await resolveRequestAuth(request);
    const schema = await engine.describeSchema(
      ctx.workspaceId,
      ctx.principalId,
    );
    return NextResponse.json(schema, {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (error) {
    return jsonError(error);
  }
}
