export default function Avatar({ profile, small = false }) {
  const size = small ? "avatar-sm" : "avatar";
  if (profile.avatar_url) return <img className={size} src={profile.avatar_url} alt="" />;
  return (
    <div className={size + " avatar-placeholder"} aria-hidden="true">
      {(profile.username[0] || "?").toUpperCase()}
    </div>
  );
}
