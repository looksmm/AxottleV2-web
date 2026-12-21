'use client';
import * as React from 'react';
import { Button } from '@/components/new/button';
import { Input } from '@/components/new/input';
import { usePresentation } from '@/lib/presentation';
import { SignInPanel } from './sign-in';
import { createWorkspace } from './tools';

export { FleetPanel } from '@/app/new/enrollment/fleet';

const Login = createWorkspace({ React, Button, Input, mode: 'login' });
export function TelegramLogin() {
  return usePresentation().workspace_tools === 'enabled' ? <Login /> : null;
}
export function SignInMethods() {
  return usePresentation().workspace_tools === 'enabled' ? <SignInPanel /> : null;
}
