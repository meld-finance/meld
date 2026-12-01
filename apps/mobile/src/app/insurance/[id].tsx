import type { InsurancePolicyInput, PolicyExtraction } from '@meld/shared';
import { router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, View } from 'react-native';

import { AISetupHint } from '@/components/ai-setup-hint';
import { Button } from '@/components/button';
import { Card } from '@/components/card';
import { DocumentAttachmentCard, toAttachedDoc, useDocumentAttachment, type AttachedDoc } from '@/components/document-attachment';
import { PolicyForm } from '@/components/policy-form';
import { Screen } from '@/components/screen';
import { ThemedText } from '@/components/themed-text';
import { Spacing } from '@/constants/theme';
import { confirm } from '@/lib/confirm';
import { POLICY_TYPE_LABELS } from '@/lib/insurance';
import { pickPdf } from '@/lib/pick-pdf';
import {
  useDeletePolicy,
  useExtractPolicy,
  useFeatures,
  useInsurancePolicy,
  useSavePolicy,
} from '@/lib/queries';

const goBack = () => (router.canGoBack() ? router.back() : router.replace('/plan'));

export default function PolicyScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const isNew = id === 'new';
  const policy = useInsurancePolicy(isNew ? undefined : id);
  const save = useSavePolicy();
  const remove = useDeletePolicy();
  const extract = useExtractPolicy();
  const features = useFeatures();
  const [extraction, setExtraction] = useState<PolicyExtraction | null>(null);

  const existing = policy.data;
  const savedDoc: AttachedDoc | null = existing?.documentId
    ? { id: existing.documentId, filename: existing.documentFilename ?? 'Policy document' }
    : null;
  const attachment = useDocumentAttachment(savedDoc);
  const busy = extract.isPending || attachment.uploading;

  const back = (
    <Pressable onPress={() => void cancel()}>
      <ThemedText type="linkPrimary">‹ Insurance</ThemedText>
    </Pressable>
  );

  async function cancel() {
    await attachment.discardUploads();
    goBack();
  }

  async function fillFromPdf() {
    const picked = await pickPdf();
    if (!picked) return;
    setExtraction(null);
    extract.mutate(picked.form, {
      onSuccess: (result) => {
        attachment.choose(toAttachedDoc(result));
        setExtraction(result);
      },
    });
  }

  function onSave(input: InsurancePolicyInput) {
    const documentId = attachment.document?.id ?? null;
    save.mutate(
      { id: isNew ? undefined : id, input: { ...input, documentId } },
      {
        onSuccess: () => {
          void attachment.discardUploads(documentId);
          goBack();
        },
      },
    );
  }

  async function onDelete() {
    if (!policy.data) return;
    const ok = await confirm(
      `Delete this ${POLICY_TYPE_LABELS[policy.data.type].toLowerCase()} policy?`,
      policy.data.documentId ? 'Its uploaded document is deleted too.' : 'This can’t be undone.',
      'Delete',
    );
    if (ok) remove.mutate(policy.data.id, { onSuccess: goBack });
  }

  if (!isNew && (policy.isPending || policy.isError)) {
    return (
      <Screen title="Policy" actions={back}>
        <ThemedText themeColor={policy.isError ? 'negative' : 'textSecondary'}>
          {policy.isError ? `Couldn’t load this policy: ${policy.error.message}` : 'Loading…'}
        </ThemedText>
      </Screen>
    );
  }

  const initial = extraction?.draft ?? existing ?? null;

  return (
    <Screen title={isNew ? 'Add policy' : existing!.carrier} actions={back}>
      {isNew && features.data?.cloudAI && (
        <Card
          title="Fill in from a PDF"
          subtitle={`Upload a policy, certificate or benefits summary and AI will fill in the form. Nothing is saved until you check it and press Save. The PDF is sent to ${features.data.cloudAIProvider === 'openrouter' ? 'OpenRouter and the model’s maker (Google for Gemini)' : 'Anthropic'} to read.`}
          action={
            <Button
              label={extraction ? 'Use another PDF' : 'Upload PDF'}
              variant="secondary"
              size="small"
              disabled={busy}
              onPress={() => void fillFromPdf()}
            />
          }>
          {extract.isPending && (
            <View style={styles.inline}>
              <ActivityIndicator />
              <ThemedText type="small" themeColor="textSecondary">
                Reading the policy. This can take up to a minute…
              </ThemedText>
            </View>
          )}
          {extract.isError && (
            <ThemedText type="small" themeColor="negative">
              {extract.error.message}
            </ThemedText>
          )}
          {extraction && (
            <View style={styles.stack}>
              <ThemedText type="small">
                Filled in from {extraction.filename}. Check every field against the document before saving.
              </ThemedText>
              {extraction.warnings.map((w) => (
                <ThemedText key={w} type="small" themeColor="warning">
                  • {w}
                </ThemedText>
              ))}
            </View>
          )}
        </Card>
      )}

      <DocumentAttachmentCard
        title="Policy document"
        subtitle="Keep a copy of the policy with it, encrypted on this computer. Attaching doesn’t send it anywhere."
        savedDoc={savedDoc}
        attachment={attachment}
        disabled={busy}>
        {isNew && features.data?.cloudAI === false && (
          <AISetupHint
            manual="Copy the details from your policy or benefits summary into the form below."
            aiDoes="read a policy PDF and fill in the form for you"
          />
        )}
      </DocumentAttachmentCard>

      <PolicyForm
        // Remount when a new draft arrives so the form picks up the extracted values.
        key={extraction?.documentId ?? existing?.id ?? 'new'}
        initial={initial}
        saving={save.isPending}
        error={save.error?.message ?? remove.error?.message ?? null}
        onSave={onSave}
        onCancel={() => void cancel()}
        onDelete={existing ? () => void onDelete() : undefined}
        deleting={remove.isPending}
      />
    </Screen>
  );
}

const styles = StyleSheet.create({
  inline: { flexDirection: 'row', alignItems: 'center', gap: Spacing.two },
  stack: { gap: Spacing.one },
});
