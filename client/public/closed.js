(function () {
  var KEY = 'closed-signed-in';
  var field = function (id) { return document.getElementById(id); };
  var say = function (text) { field('message').textContent = text; };
  // Signed in, yet this page again: not an administrator.
  if (sessionStorage.getItem(KEY)) {
    sessionStorage.removeItem(KEY);
    say("You're signed in, but only administrators can use this for now.");
  }
  field('form').addEventListener('submit', function (event) {
    event.preventDefault();
    say('Signing in…');
    fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: field('username').value, password: field('password').value }),
    })
      .then(function (res) {
        return res.json().then(function (data) {
          if (!res.ok) return say(data.error || 'Sign-in failed.');
          if (data.status === 'change') return say('Your password has to be changed. You can do that after the site reopens.');
          sessionStorage.setItem(KEY, '1');
          location.reload();
        });
      })
      .catch(function () { say('Sign-in failed. Try again.'); });
  });
})();
