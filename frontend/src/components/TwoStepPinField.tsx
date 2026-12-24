import React from 'react';
import { KeyRound } from 'lucide-react-native';
import { Field } from '@/components/Controls';

/** A masked 6-digit PIN box (system number pad). Digits stay in the caller's state only. */
export function TwoStepPinField({ label, value, onChange, onSubmit, autoFocus, editable = true }: {
  label?: string; value: string; onChange: (pin: string) => void; onSubmit?: () => void; autoFocus?: boolean; editable?: boolean;
}) {
  return (
    <Field
      label={label} icon={KeyRound} value={value} onChangeText={(t) => onChange(t.replace(/\D/g, '').slice(0, 6))}
      placeholder="••••••" keyboardType="number-pad" password maxLength={6} autoComplete="off" importantForAutofill="no"
      returnKeyType="go" onSubmitEditing={onSubmit} autoFocus={autoFocus} editable={editable} style={{ letterSpacing: 6, fontSize: 18 }}
    />
  );
}
