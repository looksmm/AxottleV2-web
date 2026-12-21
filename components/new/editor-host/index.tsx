'use client';

import * as React from 'react';
import { useI18n } from '@/lib/i18n';
import { Button } from '../button';
import { Dialog } from '../dialog';
import { Input } from '../input';
import { createEditorRoute } from './route';

type Props = {
  tag: string;
  hasChanges?: boolean;
  saving?: boolean;
  children?: React.ReactNode;
  project: string;
};

const Editor = createEditorRoute({ React, Button, Modal: Dialog, Input }) as React.ComponentType<Props & { lang: string }>;

export function PanelEditor(props: Props) {
  const { lang } = useI18n();
  return <Editor {...props} lang={lang} />;
}
