CREATE TABLE IF NOT EXISTS users (
  id BIGSERIAL PRIMARY KEY,
  username VARCHAR(24) UNIQUE NOT NULL,
  email VARCHAR(255) UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  date_of_birth DATE NOT NULL,
  bio VARCHAR(240) NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS rooms (
  id BIGSERIAL PRIMARY KEY,
  slug VARCHAR(60) UNIQUE NOT NULL,
  name VARCHAR(80) NOT NULL,
  description VARCHAR(180) NOT NULL,
  category VARCHAR(30) NOT NULL,
  tier VARCHAR(12) NOT NULL DEFAULT 'Bronze',
  accent VARCHAR(12) NOT NULL DEFAULT 'pink',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS messages (
  id BIGSERIAL PRIMARY KEY,
  room_id BIGINT NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body VARCHAR(1000) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS reports (
  id BIGSERIAL PRIMARY KEY,
  reporter_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message_id BIGINT REFERENCES messages(id) ON DELETE SET NULL,
  reason VARCHAR(80) NOT NULL,
  details VARCHAR(500) NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS blocks (
  blocker_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  blocked_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (blocker_id, blocked_id),
  CHECK (blocker_id <> blocked_id)
);
INSERT INTO rooms (slug,name,description,category,tier,accent) VALUES
('lounge','Straight Chat Lounge','General chat for straight adults.','Straight','Bronze','pink'),
('meet-chat','Meet & Chat','Meet new people and make new friends.','Straight','Bronze','pink'),
('adults-only','18+ Adults Only','Adults-only conversation. Keep it respectful.','Straight','Bronze','pink'),
('uk-chat','UK Chat','Chat with people from across the UK.','Straight','Bronze','pink'),
('random-chat','Random Chat','Jump into a random conversation.','Straight','Bronze','pink'),
('new-friends','Make New Friends','Friendly chat to meet new people.','Straight','Silver','blue'),
('relationships','Relationships & Dating','Chat, flirt and find something real.','Straight','Silver','blue'),
('flirt-fun','Flirt & Fun','Light-hearted, friendly flirting.','Straight','Silver','blue'),
('life-chat','Life & Chat','Talk about daily life, hobbies and more.','Straight','Silver','blue'),
('night-owls','Night Owls','A lively room for late-night chatters.','Straight','Silver','blue'),
('gaming','Gaming Chat','Games, consoles and gaming chat.','Straight','Silver','blue'),
('movies','Movies & TV','Films, series and recommendations.','Straight','Silver','blue'),
('music','Music Fans','Share music and discover new artists.','Straight','Silver','blue'),
('travel','Travel & Adventure','Places to go and stories to share.','Straight','Silver','blue'),
('fitness','Fitness & Wellbeing','Motivation, routines and healthy habits.','Straight','Silver','blue'),
('vip-lounge','VIP Lounge','A premium members community.','Straight','Gold','gold'),
('adults-playground','Adults Playground','Grown-up conversation with clear boundaries.','Straight','Gold','gold'),
('couples-singles','Couples & Singles','Meet and chat with like-minded adults.','Straight','Gold','gold'),
('cam-chat','Cam & Chat','Video-chat community.','Straight','Gold','gold'),
('gold-room','The Gold Room','An exclusive members room.','Straight','Gold','gold'),
('party-social','Party & Social','Plans, nights out and good conversation.','Straight','Gold','gold'),
('games-challenges','Games & Challenges','Play community games together.','Straight','Gold','gold'),
('naughty-chat','Naughty Chat','Adult-themed chat. No explicit media or harassment.','Straight','Gold','gold'),
('weekend-vibes','Weekend Vibes','Chill, relax and meet people.','Straight','Gold','gold'),
('deep-chats','Deep Chats','Thoughtful conversations and big questions.','Straight','Gold','gold'),
('pets-animals','Pets & Animals','Share stories about your pets.','Straight','Gold','gold'),
('hobbies','Hobbies & Interests','Find people who love what you love.','Straight','Gold','gold'),
('cars-motors','Cars & Motors','Everything automotive.','Straight','Gold','gold'),
('home-lifestyle','Home & Lifestyle','Home projects, style and everyday life.','Straight','Gold','gold'),
('worldwide','Worldwide Chat','Meet adults from around the world.','Straight','Gold','gold')
ON CONFLICT (slug) DO NOTHING;
