import { redirect } from 'next/navigation';

export default function LegacySchemaRedirect() {
  redirect('/settings/schema');
}
