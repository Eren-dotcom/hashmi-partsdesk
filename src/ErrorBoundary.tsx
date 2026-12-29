// ── Recoverable error boundary (v1.2.5 crash fix) ────────────────────────────
// A throw inside render/effects used to take the whole app down (force close on
// the phone). This boundary keeps the app alive: it shows what broke, lets the
// user retry / clear the search / go back, and records the error locally
// (src/errorLog.ts) so the failure is diagnosable on the device.

import { Component, type ReactNode } from 'react';
import { ScrollView, Text, View } from 'react-native';
import { COLORS } from './constants';
import { F, NBButton, NBCard, Sticker, type BtnVariant } from './components';
import { logLocalError } from './errorLog';

export interface ErrorBoundaryAction {
  title: string;
  onPress: () => void;
  variant?: BtnVariant;
}

interface Props {
  /** Short tag recorded with the error ("app", "catalogue-search", …). */
  where: string;
  children: ReactNode;
  title?: string;
  help?: string;
  actions?: ErrorBoundaryAction[];
}

interface State {
  error: Error | null;
  /** Bumped by every successful retry so a fresh subtree is mounted. */
  attempt: number;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, attempt: 0 };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  componentDidCatch(error: Error): void {
    void logLocalError(this.props.where, error);
  }

  /** Drop the error and remount the subtree (Retry). */
  reset = (): void => {
    this.setState((s) => ({ error: null, attempt: s.attempt + 1 }));
  };

  render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    const message = error && error.message ? error.message : String(error || 'Unknown error');
    const actions = this.props.actions || [];
    return (
      <View style={{ flex: 1, backgroundColor: COLORS.bg }}>
        <ScrollView contentContainerStyle={{ padding: 16, paddingTop: 28, gap: 12 }}>
          <Sticker text="RECOVERED FROM AN ERROR" variant="red" />
          <Text style={{ fontFamily: F.black, fontSize: 20, color: COLORS.black }}>
            {this.props.title || 'This screen hit a problem'}
          </Text>
          <NBCard style={{ gap: 8 }}>
            <Text style={{ fontFamily: F.bodyBlack, fontSize: 11, color: COLORS.muted, letterSpacing: 0.6 }}>WHAT FAILED</Text>
            <Text style={{ fontFamily: F.body, fontSize: 12, color: COLORS.black }}>{message}</Text>
            <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
              Nothing was deleted or changed. The details are saved on this phone (last 10 errors) so it can be fixed — this
              screen never closes the app.
            </Text>
          </NBCard>
          <NBButton title="↻ Try again" variant="lime" onPress={this.reset} />
          {actions.map((a) => (
            <NBButton
              key={a.title}
              title={a.title}
              variant={a.variant || 'outline'}
              onPress={() => {
                try {
                  a.onPress();
                } finally {
                  this.reset();
                }
              }}
            />
          ))}
          <Text style={{ fontFamily: F.body, fontSize: 11, color: COLORS.muted }}>
            {this.props.help || 'If it keeps happening, note the message above and reopen the app.'}
          </Text>
        </ScrollView>
      </View>
    );
  }
}

export default ErrorBoundary;
