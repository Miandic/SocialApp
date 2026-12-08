import {
  chatItem, createDirectChat, expect, message, openChat, reloadSignedIn, sendText, showChats, test,
} from "./fixtures.js";

test.skip(process.env.E2E_ENCRYPTED_WEB_CHAT !== "true", "requires encrypted web chat");

test("registered devices can read a message that the server stores as ciphertext", async ({ app }) => {
  const [alice, bob] = await Promise.all([app.createAccount("encrypted_a"), app.createAccount("encrypted_b")]);
  const [sender, recipient] = await Promise.all([app.newPage(alice), app.newPage(bob)]);
  await createDirectChat(sender, bob);
  await showChats(recipient);
  await openChat(recipient, alice.username);

  const text = "Only the devices should read this";
  await sendText(sender, text);
  await expect(message(recipient, text)).toBeVisible();
  await reloadSignedIn(recipient);
  await showChats(recipient);
  await openChat(recipient, alice.username);
  await expect(message(recipient, text)).toBeVisible();

  const chatId = await chatItem(sender, bob.username).getAttribute("data-chat-id");
  const accessToken = await sender.evaluate(() => localStorage.getItem("access_token"));
  const response = await sender.request.get(`/api/messenger/chats/${chatId}/messages`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  await expect(response).toBeOK();
  expect(await response.json()).toMatchObject([{ encrypted_content: "e2ee", nonce: "" }]);
});
