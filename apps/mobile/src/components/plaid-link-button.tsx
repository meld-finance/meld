import { Alert } from 'react-native';

import { Button } from '@/components/button';

export type PlaidLinkLauncherOptions = {
  /** Set to repair an existing connection (Plaid update mode). */
  itemId?: string;
  /** With itemId: also ask the bank to share account and routing numbers. */
  consentAuth?: boolean;
  onLinked?: () => void;
  onError?: (message: string) => void;
};

export type PlaidLinkButtonProps = PlaidLinkLauncherOptions & {
  label?: string;
  variant?: 'primary' | 'secondary' | 'danger';
  size?: 'regular' | 'small';
};

/** Launches Plaid Link imperatively; native mobile linking lands in a later phase. */
export function usePlaidLinkLauncher(_options: PlaidLinkLauncherOptions = {}) {
  return {
    loading: false,
    start: () => {
      Alert.alert('Use the web app', 'Linking accounts on mobile is coming soon. Use the web app for now.');
    },
  };
}

// Native Plaid Link needs react-native-plaid-link-sdk and a development build;
// that lands with the mobile phase. Until then, linking happens on web.
export function PlaidLinkButton({ itemId, label, variant, size }: PlaidLinkButtonProps) {
  const { start, loading } = usePlaidLinkLauncher({ itemId });
  return (
    <Button
      label={label ?? (itemId ? 'Reconnect' : 'Link account')}
      variant={variant}
      size={size}
      loading={loading}
      onPress={start}
    />
  );
}
