/** OPEN IN CHAT, beside the name of the item's ferret and in the same line: a press leads to that chat, with the item as what is written about there. */
export const OpenInChat = ({ onOpen }: { readonly onOpen: () => void }) => (
  <button className="fy-ask-page__meta fy-ask-state__chat" data-ask-in-chat="" onClick={onOpen} type="button">
    Open in chat
  </button>
);
