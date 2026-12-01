import { createContext, useContext, useMemo, useRef, type ReactNode } from 'react';
import { Platform, ScrollView, StyleSheet, View, type ScrollViewInstance, type ScrollViewProps } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { MaxContentWidth, Spacing, WideContentWidth } from '@/constants/theme';
import { useSetupStatus } from '@/lib/setup';

export type ScreenScroll = {
  scrollTo: (y: number, animated?: boolean) => void;
};

const ScreenScrollContext = createContext<ScreenScroll>({ scrollTo: () => {} });

/** Returns a helper to scroll the nearest ancestor `<Screen>` ScrollView. */
export function useScreenScroll(): ScreenScroll {
  return useContext(ScreenScrollContext);
}

type Props = {
  /** Omit to render the screen's own header inside `children`. */
  title?: string;
  /** Rendered to the right of the title. */
  actions?: ReactNode;
  children: ReactNode;
  /** Set false when the child manages its own scrolling (e.g. a FlatList). */
  scroll?: boolean;
  refreshControl?: ScrollViewProps['refreshControl'];
  /** Use the wider dashboard column. */
  wide?: boolean;
};

export function Screen({ title, actions, children, scroll = true, refreshControl, wide }: Props) {
  const demo = useSetupStatus().data?.demo ?? false;
  const scrollRef = useRef<ScrollViewInstance>(null);
  const screenScroll = useMemo<ScreenScroll>(
    () => ({
      scrollTo: (y, animated = false) => scrollRef.current?.scrollTo({ y: Math.max(0, y), animated }),
    }),
    [],
  );
  const header = (title || actions) && (
    <View style={styles.header}>
      {title && (
        <ThemedText type="subtitle" style={styles.title}>
          {title}
        </ThemedText>
      )}
      {actions && <View style={styles.actions}>{actions}</View>}
    </View>
  );
  const content = [styles.content, wide && styles.wide];

  return (
    <ScreenScrollContext.Provider value={screenScroll}>
      <ThemedView style={styles.fill}>
        <SafeAreaView style={styles.fill} edges={Platform.OS !== 'web' && demo ? ['left', 'right'] : ['top', 'left', 'right']}>
          {scroll ? (
            <ScrollView ref={scrollRef} contentContainerStyle={content} refreshControl={refreshControl}>
              {header}
              {children}
            </ScrollView>
          ) : (
            <View style={[content, styles.fill]}>
              {header}
              {children}
            </View>
          )}
        </SafeAreaView>
      </ThemedView>
    </ScreenScrollContext.Provider>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: {
    width: '100%',
    maxWidth: MaxContentWidth,
    alignSelf: 'center',
    padding: Spacing.four,
    gap: Spacing.three,
  },
  wide: { maxWidth: WideContentWidth },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.three },
  title: { flex: 1, flexShrink: 1, minWidth: 0 },
  actions: { flexDirection: 'row', gap: Spacing.two, flexShrink: 0 },
});
