import { useRef } from "react";
import Composer from "../../composer/Composer.jsx";
import { serializeDraft } from "../../composer/editor.js";

export default function MessageComposer({ client, chat, ...props }) {
  const lastTyped = useRef(0);
  function typing() {
    const now = Date.now();
    if (now - lastTyped.current > 2000) client.send({ type: "typing", chat_id: chat.id });
    lastTyped.current = now;
  }

  return (
    <Composer
      {...props}
      interactive={!chat.is_group}
      preservePlainText={!chat.is_saved}
      onTyping={typing}
      serializeText={serializeDraft}
      send={({ content, document }) => document
        ? client.publish(chat, JSON.stringify(document), "interactive")
        : client.publish(chat, content, "text")
      }
    />
  );
}
