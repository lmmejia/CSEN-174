"use client";
import { useState, useEffect } from "react";
import { auth, db } from "../../../lib/firebase";
import {
  addDoc,
  arrayUnion,
  arrayRemove,
  collection,
  doc,
  getDoc,
  onSnapshot,
  query,
  serverTimestamp,
  updateDoc,
  where,
  getDocs,
} from "firebase/firestore";
import { avatars } from "../../signup/profilepics";

const CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function initials(name) {
  const parts = String(name || "").trim().split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  return (parts[0] || "??").slice(0, 2).toUpperCase();
}

// make random code
function randomCode() {
  let suffix = "";
  for (let i = 0; i < 4; i++) {
    suffix += CHARS.charAt(Math.floor(Math.random() * CHARS.length));
  }
  return `SCURRY-${suffix}`;
}

// keep generating until the code is not already used by another group
async function generateUniqueCode() {
  while (true) {
    const code = randomCode();
    const snap = await getDocs(query(collection(db, "groups"), where("code", "==", code)));
    if (snap.empty) return code;
  }
}

export default function Groups({ onClose }) {
  const [groups, setGroups] = useState([]);
  const [names, setNames] = useState({});
  const [uid, setUid] = useState(null);
  const [inviteCode, setInviteCode] = useState("");
  const [groupName, setGroupName] = useState("");
  const [createdCode, setCreatedCode] = useState("");
  const [addCodes, setAddCodes] = useState({});
  const [inviteError, setInviteError] = useState("");
  const [memberErrors, setMemberErrors] = useState({});
  const [error, setError] = useState("");

  useEffect(() => {
    let unsubSnapshot = null; // Initialize unsubSnapshot to null

    const unsubAuth = auth.onAuthStateChanged((user) => {
      if (unsubSnapshot) {
        unsubSnapshot(); // Unsubscribe from the previous snapshot listener
      }
      if (!user) {
        setUid(null);
        setGroups([]);
        setNames({});
        return;
      }

      setUid(user.uid);

      // live updates: runs again whenever a group this user is in changes
      unsubSnapshot = onSnapshot(
        query(collection(db, "groups"), where("members", "array-contains", user.uid)),
        async (snap) => {
          const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
          setGroups(list);

          // look up a display name for each member
          const ids = [...new Set(list.flatMap((g) => g.members || []))];
          const docs = await Promise.all(ids.map((id) => getDoc(doc(db, "users", id))));
          const next = {};
          docs.forEach((d) => {
            if (d.exists()) {
              const data = d.data();
              const name = `${data.firstName || ""} ${data.lastName || ""}`.trim();
              next[d.id] = {
                name: name || "member",
                avatar: data.avatar,
              };
            }
          });
          setNames(next);
        }
      );
    });

    return () => {
      unsubAuth();
      if (unsubSnapshot) unsubSnapshot();
    };
  }, []);

  async function handleJoin() {
    setInviteError("");
    try {
      const myUid = auth.currentUser?.uid;
      if (!myUid) {
        setInviteError("Log in first");
        return;
      }

      const code = inviteCode.trim().toUpperCase();
      if (!code) {
        setInviteError("Invite code cannot be empty");
        return;
      }

      // Check if the invite code exists
      const snap = await getDocs(query(collection(db, "groups"), where("code", "==", code)));
      if (snap.empty) {
        setInviteError("Invite code does not exist");
        return;
      }

      const groupDoc = snap.docs[0];
      const members = groupDoc.data().members || [];

      // Prevent joining a group you are already in
      if (members.includes(myUid)) {
        setInviteError("Already in this group");
        return;
      }

      // Add this user to the group's members array
      await updateDoc(doc(db, "groups", groupDoc.id), {
        members: arrayUnion(myUid),
      });
      setInviteCode("");
    } catch (err) {
      setInviteError(err.message);
    }
  }

  async function handleCreate() {
    setError("");
    setCreatedCode("");
    try {
      const myUid = auth.currentUser?.uid;
      if (!myUid) {
        setError("Log in first");
        return;
      }

      const name = groupName.trim();
      if (!name) {
        setError("Group name cannot be empty");
        return;
      }

      // Save a new group with a fresh invite code; creator starts as the only member
      const code = await generateUniqueCode();
      await addDoc(collection(db, "groups"), {
        name,
        code,
        creatorId: myUid,
        members: [myUid],
        createdAt: serverTimestamp(),
      });

      // Show the code so it can be shared
      setCreatedCode(code);
      setGroupName("");
    } catch (err) {
      setError(err.message);
    }
  }

  function setMemberError(groupId, message) {
    setMemberErrors((prev) => ({ ...prev, [groupId]: message }));
  }

  async function handleAddMember(group) {
    setMemberError(group.id, "");
    try {
      const myUid = auth.currentUser?.uid;
      if (!myUid) {
        setMemberError(group.id, "Log in first");
        return;
      }

      // only the lead can add people
      if (group.creatorId !== myUid) {
        setMemberError(group.id, "Only the group creator can add members");
        return;
      }

      const code = (addCodes[group.id] || "").trim();
      if (!code) {
        setMemberError(group.id, "Friend code cannot be empty");
        return;
      }

      // find the person by the friend code on their account
      const snap = await getDocs(query(collection(db, "users"), where("friendCode", "==", code)));
      if (snap.empty) {
        setMemberError(group.id, "Friend code does not exist");
        return;
      }

      const memberId = snap.docs[0].id;
      if (memberId === myUid) {
        setMemberError(group.id, "Cannot add yourself");
        return;
      }
      if ((group.members || []).includes(memberId)) {
        setMemberError(group.id, "Already in this group");
        return;
      }

      await updateDoc(doc(db, "groups", group.id), {
        members: arrayUnion(memberId),
      });
      setAddCodes((prev) => ({ ...prev, [group.id]: "" }));
    } catch (err) {
      setMemberError(group.id, err.message);
    }
  }

  async function handleRemoveMember(group, memberId) {
    setError("");
    try {
      const myUid = auth.currentUser?.uid;
      if (!myUid) {
        setError("Log in first");
        return;
      }

      // only the lead can remove people, and the lead stays in the group
      if (group.creatorId !== myUid) {
        setError("Only the group creator can remove members");
        return;
      }
      if (memberId === group.creatorId) {
        setError("The group creator cannot be removed");
        return;
      }

      await updateDoc(doc(db, "groups", group.id), {
        members: arrayRemove(memberId),
      });
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <div>
      <h1>Add to Scurry</h1>
      <p className="profile-handle">Join a crew or start your own</p>

      <h2 className="profile-subhead">Join a group</h2>
      <div className="profile-form-row">
        <div className="profile-field">
          <input
            value={inviteCode}
            onChange={(e) => {
              setInviteCode(e.target.value);
              setInviteError("");
            }}
            placeholder="Enter invite code"
            aria-invalid={inviteError ? "true" : undefined}
            className={inviteError ? "profile-input-invalid" : undefined}
          />
          {inviteError && <p className="profile-field-error">{inviteError}</p>}
        </div>
        <button className="profile-mini" type="button" onClick={handleJoin}>join</button>
      </div>

      <h2 className="profile-subhead">Create a group</h2>
      <div className="profile-form-row">
        <div className="profile-field">
          <input
            value={groupName}
            onChange={(e) => setGroupName(e.target.value)}
            placeholder="Give your group a name"
          />
        </div>
        <button className="profile-mini" type="button" onClick={handleCreate}>create</button>
      </div>

      {createdCode && (
        <div className="profile-empty-card">
          <p className="profile-subhead">Share your invite code</p>
          <p className="profile-name">{createdCode}</p>
          <p className="profile-handle">Share this code with friends to grow your crew.</p>
        </div>
      )}

      <h2 className="profile-subhead">Your groups</h2>
      {groups.length === 0 ? (
        <p className="profile-empty-card">No groups yet. Create one or join with an invite code.</p>
      ) : (
        <div className="profile-requests">
          {groups.map((g) => {
            const isLead = g.creatorId === uid;
            return (
              <div key={g.id}>
                <div className="profile-row">
                  <span className="profile-avatar" aria-hidden="true">{initials(g.name || "Group")}</span>
                  <div className="profile-person">
                    <p className="profile-name">{g.name}</p>
                    <p className="profile-handle">{g.code}</p>
                  </div>
                  <span className="profile-pill">{isLead ? "Lead" : "Member"}</span>
                </div>
                <ul className="profile-rows">
                  {(g.members || []).map((id) => {
                    const person = names[id];
                    const memberAvatar = avatars.find((item) => item.id === person?.avatar) || avatars[0];
                    return (
                      <li key={id} className="profile-row">
                        <img className="profile-avatar" src={memberAvatar.src} alt="" />
                        <div className="profile-person">
                          <p className="profile-name">{person?.name || "member"}</p>
                        </div>
                        <div className="profile-row-actions">
                          {id === g.creatorId && <span className="profile-pill">Lead</span>}
                          {isLead && id !== g.creatorId && (
                            <button
                              className="profile-mini profile-mini-ghost"
                              type="button"
                              onClick={() => handleRemoveMember(g, id)}
                            >
                              remove
                            </button>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
                {isLead && (
                  <div className="profile-form-row">
                    <div className="profile-field">
                      <input
                        value={addCodes[g.id] || ""}
                        onChange={(e) => {
                          setAddCodes((prev) => ({ ...prev, [g.id]: e.target.value }));
                          setMemberError(g.id, "");
                        }}
                        placeholder="Enter friend code"
                        aria-invalid={memberErrors[g.id] ? "true" : undefined}
                        className={memberErrors[g.id] ? "profile-input-invalid" : undefined}
                      />
                      {memberErrors[g.id] && <p className="profile-field-error">{memberErrors[g.id]}</p>}
                    </div>
                    <button className="profile-mini" type="button" onClick={() => handleAddMember(g)}>add</button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {error && <p className="profile-field-error">{error}</p>}
      <button className="profile-mini profile-mini-ghost profile-close" type="button" onClick={onClose}>close</button>
    </div>
  );
}
