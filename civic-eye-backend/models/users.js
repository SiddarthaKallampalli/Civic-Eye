const { ObjectId } = require('mongodb');

class User {
  constructor(data) {
    this.username = data.username;
    this.email = data.email;
    this.password = data.password; 
    this.role = data.role || 'user'; 
  }
}

module.exports = User;
