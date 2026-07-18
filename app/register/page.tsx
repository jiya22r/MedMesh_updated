'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';

export default function RegisterPage() {
  const router = useRouter();
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [registrationNumber, setRegistrationNumber] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setMessage('');
    const response = await fetch('/api/auth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fullName, email, password, registrationNumber }) });
    const result = await response.json(); setBusy(false);
    if (!result.ok) return setMessage(result.error.message);
    setMessage('Registration saved. Sign in to complete your profile.');
    setTimeout(() => router.push('/login'), 900);
  }
  return <main className="login-shell"><section className="login-intro"><a className="brand" href="/"><span>✣</span> MEDMESH</a><h1>Start your health record with clear ownership.</h1><p>Information entered here begins as patient-owned and is never silently represented as clinician-verified.</p></section><section className="login-card"><div className="eyebrow">PATIENT REGISTRATION</div><h2>Create your demo account</h2><form onSubmit={submit}><label>Full name<input required value={fullName} onChange={e => setFullName(e.target.value)} /></label><label>Email<input required type="email" value={email} onChange={e => setEmail(e.target.value)} /></label><label>Password<input required type="password" minLength={8} value={password} onChange={e => setPassword(e.target.value)} /></label><label>Registration number<input required value={registrationNumber} onChange={e => setRegistrationNumber(e.target.value)} /></label>{message && <p className="error" role="alert">{message}</p>}<button className="button primary full" disabled={busy}>{busy ? 'Creating account…' : 'Create account'}</button></form><p className="fineprint">Synthetic demo only. Do not enter real medical information.</p></section></main>;
}
