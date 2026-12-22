import { type PluginChatFooterItemProps, useRpc, useSubscription } from "@getpaseo/plugin/client";
import { TextInput } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { answerSecretRpc, pendingSecretsSub, type SecretRequest } from "../shared/secrets";

type Props = Pick<PluginChatFooterItemProps, "theme">;

/** Masked input boxes for every secret the agent is waiting on. */
export function SecretBoxes({ agentId, theme }: PluginChatFooterItemProps) {
  const [requests, setRequests] = useState<SecretRequest[]>([]);
  useSubscription(pendingSecretsSub, { agentId }, setRequests);
  return requests.map((r) => <SecretBox key={r.id} request={r} theme={theme} />);
}

function SecretBox({ request, theme }: Props & { request: SecretRequest }) {
  const answer = useRpc(answerSecretRpc);
  const [value, setValue] = useState("");
  const { colors } = theme;
  const fontSize = theme.fontSize?.base ?? 14;
  const send = (v: string | null) => {
    setValue("");
    void answer({ id: request.id, value: v });
  };
  const button = (label: string, onPress: () => void, primary: boolean) => (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={{
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderRadius: 6,
        backgroundColor: primary ? colors.accent : colors.surface2,
      }}
    >
      <Text style={{ color: primary ? colors.accentForeground : colors.foreground, fontSize }}>{label}</Text>
    </Pressable>
  );
  return (
    <View style={{ marginTop: 8, padding: 12, gap: 8, borderRadius: 8, backgroundColor: colors.surface1 }}>
      <Text style={{ color: colors.foreground, fontSize }}>🔒 The agent asks for: {request.label}</Text>
      <Text style={{ color: colors.foregroundMuted, fontSize: theme.fontSize?.sm ?? 12 }}>
        Not sent to the chat. The agent can read it for {request.minutes} min, then it is deleted.
      </Text>
      <TextInput
        value={value}
        onChangeText={setValue}
        onSubmitEditing={() => value && send(value)}
        secureTextEntry
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="off"
        placeholder="Paste secret"
        placeholderTextColor={colors.foregroundMuted}
        style={{
          color: colors.foreground,
          fontSize,
          padding: 8,
          borderRadius: 6,
          borderWidth: 1,
          borderColor: colors.border,
          backgroundColor: colors.surface0,
        }}
      />
      <View style={{ flexDirection: "row", gap: 8, justifyContent: "flex-end" }}>
        {button("Decline", () => send(null), false)}
        {button("Send", () => value && send(value), true)}
      </View>
    </View>
  );
}
