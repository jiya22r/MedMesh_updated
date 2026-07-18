import { dispatch } from '@/lib/api';
export const dynamic = 'force-dynamic';
type Ctx = { params: Promise<{ path: string[] }> };
const run = async (request: Request, context: Ctx) => dispatch(request, (await context.params).path);
export const GET = run; export const POST = run; export const PATCH = run; export const DELETE = run;
