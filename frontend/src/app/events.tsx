import React, { useCallback, useState } from 'react';
import { ActivityIndicator, FlatList, View } from 'react-native';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { CalendarDays, Plus } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Chip, EmptyState, Fab } from '@/components/Controls';
import { EventRow } from '@/components/EventRow';
import { Header } from '@/components/Header';
import { Screen } from '@/components/Screen';
import type { CallEvent } from '@/lib/callLinks';
import { nav } from '@/lib/nav';
import { useApp } from '@/store/AppStore';
import { colors } from '@/theme';

/** Calls ⋮ → Events (upcoming / past) and Scheduled calls (`?kind=scheduled`: upcoming only): calls you host or are
 *  invited to. */
/** the last lists loaded this session (upcoming / past): shown offline instead of an empty screen */
const lastLoaded: Partial<Record<'upcoming' | 'past', CallEvent[]>> = {};

export default function Events() {
  const { kind } = useLocalSearchParams<{ kind?: string }>();
  const scheduledOnly = kind === 'scheduled';
  const { state, callControls, toast } = useApp();
  const [past, setPast] = useState(false);
  const [events, setEvents] = useState<CallEvent[] | null>(() => lastLoaded.upcoming ?? null);
  const offline = state.live && !state.online;
  const slot = past ? 'past' : 'upcoming';
  const hasPort = !!callControls.group;

  useFocusEffect(useCallback(() => {
    const port = callControls.group;
    if (!state.live || !port || offline) { setEvents(lastLoaded[slot] ?? []); return; }
    let cancelled = false;
    port.request<{ events: CallEvent[] }>(`/calls/events${past ? '?past=1' : ''}`)
      .then((r) => { if (!cancelled) { lastLoaded[slot] = r.events; setEvents(r.events); } })
      .catch(() => { if (!cancelled) { setEvents(lastLoaded[slot] ?? []); toast('Couldn’t load events'); } });
    return () => { cancelled = true; };
  }, [state.live, past, offline, hasPort])); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Screen>
      <Header title={scheduledOnly ? 'Scheduled calls' : 'Events'} />
      {!scheduledOnly ? (
        <View style={{ flexDirection: 'row', gap: 8, paddingHorizontal: 16, paddingBottom: 8 }}>
          <Chip label="Upcoming" active={!past} onPress={() => { setEvents(null); setPast(false); }} />
          <Chip label="Past" active={past} onPress={() => { setEvents(null); setPast(true); }} />
        </View>
      ) : null}
      {offline ? (
        <AppText variant="caption" color={colors.textSecondary} style={{ textAlign: 'center', paddingHorizontal: 20, paddingBottom: 6 }}>
          {events?.length ? 'You’re offline — showing the last events loaded' : 'You’re offline — events load when you’re connected'}
        </AppText>
      ) : null}
      {events === null ? (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}><ActivityIndicator color={colors.accentText} /></View>
      ) : (
        <FlatList
          data={events}
          keyExtractor={(e) => e.id}
          contentContainerStyle={{ paddingBottom: 120, flexGrow: 1 }}
          renderItem={({ item }) => <EventRow ev={item} onPress={() => nav.push({ pathname: '/event/[id]', params: { id: item.id } })} />}
          ListEmptyComponent={
            <EmptyState
              icon={CalendarDays}
              title={past ? 'No past events' : scheduledOnly ? 'No scheduled calls' : 'No upcoming events'}
              sub={past ? undefined : 'Schedule a call and share the link — it shows up here for you and your guests.'}
            />
          }
        />
      )}
      <Fab icon={Plus} label="Schedule call" onPress={() => nav.push('/schedule-call')} style={{ position: 'absolute', right: 16, bottom: 16 }} />
    </Screen>
  );
}
